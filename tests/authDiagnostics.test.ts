import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The in-memory auth trail: capped in memory, never written to SQLite
// localStorage, and limited to event names, outcomes and durations — never
// tokens or account details.
type Diagnostics = typeof import('@/lib/authDiagnostics');

const storageSpies = {
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
};

async function freshModule(): Promise<Diagnostics> {
  vi.resetModules();
  return import('@/lib/authDiagnostics');
}

beforeEach(() => {
  storageSpies.getItem.mockReset();
  storageSpies.setItem.mockReset();
  storageSpies.removeItem.mockReset();
  vi.stubGlobal('window', { localStorage: storageSpies });
  vi.stubGlobal('localStorage', storageSpies);
});

afterEach(() => vi.unstubAllGlobals());

describe('auth diagnostics ring buffer', () => {
  it('keeps only the newest entries in memory without writing to localStorage', async () => {
    const diagnostics = await freshModule();
    const total = diagnostics.AUTH_DIAGNOSTICS_LIMIT + 7;
    for (let i = 0; i < total; i += 1) {
      diagnostics.recordAuthDiagnostic('resume', { detail: `n${i}` });
    }

    const entries = diagnostics.readAuthDiagnostics();
    expect(entries).toHaveLength(diagnostics.AUTH_DIAGNOSTICS_LIMIT);
    expect(entries[0].detail).toBe('n7');
    expect(entries.at(-1)?.detail).toBe(`n${total - 1}`);
    expect(storageSpies.getItem).not.toHaveBeenCalled();
    expect(storageSpies.setItem).not.toHaveBeenCalled();
    expect(storageSpies.removeItem).not.toHaveBeenCalled();
  });

  it('clears the in-memory trail without touching storage', async () => {
    const diagnostics = await freshModule();
    diagnostics.recordAuthDiagnostic('set-save:timeout');
    expect(diagnostics.readAuthDiagnostics()).toHaveLength(1);
    diagnostics.clearAuthDiagnostics();
    expect(diagnostics.readAuthDiagnostics()).toHaveLength(0);
    expect(storageSpies.getItem).not.toHaveBeenCalled();
    expect(storageSpies.setItem).not.toHaveBeenCalled();
    expect(storageSpies.removeItem).not.toHaveBeenCalled();
  });

  it('times token refreshes without recording the request or response contents', async () => {
    const diagnostics = await freshModule();
    const inner = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: 'secret-access', refresh_token: 'secret-refresh' }))
      .mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValue(Response.json([]));
    const fetchWithDiagnostics = diagnostics.withRefreshDiagnostics(inner);
    const refreshUrl = 'https://abc.supabase.co/auth/v1/token?grant_type=refresh_token';
    const body = JSON.stringify({ refresh_token: 'secret-refresh' });

    await fetchWithDiagnostics(refreshUrl, { method: 'POST', body });
    await fetchWithDiagnostics(refreshUrl, { method: 'POST', body });
    await expect(fetchWithDiagnostics(refreshUrl, { method: 'POST', body })).rejects.toThrow('Load failed');
    await fetchWithDiagnostics('https://abc.supabase.co/rest/v1/sets?id=eq.1');

    const entries = diagnostics.readAuthDiagnostics();
    expect(entries.map((entry) => [entry.event, entry.outcome])).toEqual([
      ['refresh:start', undefined],
      ['refresh:end', 'ok'],
      ['refresh:start', undefined],
      ['refresh:end', 'http:400'],
      ['refresh:start', undefined],
      ['refresh:end', 'TypeError'],
    ]);
    expect(entries.filter((entry) => entry.event === 'refresh:end').every((entry) => typeof entry.durationMs === 'number')).toBe(true);
    expect(inner).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(entries)).not.toMatch(/secret|token|abc\.supabase/);
    expect(storageSpies.setItem).not.toHaveBeenCalled();
  });
});
