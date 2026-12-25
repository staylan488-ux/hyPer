import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { external_id: string; kilograms: number; measured_at: string };
type Answer = { data: unknown; error: { message: string } | null; status: number };

const server = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  tries: 0,
  /** What the connection does with the next tries, in order; then all is well. */
  drops: [] as Array<'lost' | 'answer lost' | 'refused'>,
}));

vi.mock('@/lib/authDiagnostics', () => ({ recordAuthDiagnostic: vi.fn() }));
vi.mock('@/lib/authResume', () => ({ pendingAuthRecovery: async () => {}, recoverAuthSession: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => ({
      upsert: (row: Row) => {
        const query = {
          select: () => query,
          abortSignal: () => query,
          single: () => {
            server.tries += 1;
            const drop = server.drops.shift();
            if (drop === 'refused') return Promise.resolve<Answer>({ data: null, error: { message: 'Not allowed' }, status: 403 });
            const saved = { id: `row-${row.external_id}`, ...row };
            if (drop !== 'lost') server.rows.set(row.external_id, saved);
            return drop ? new Promise<Answer>(() => {}) : Promise.resolve<Answer>({ data: saved, error: null, status: 201 });
          },
        };
        return query;
      },
    }),
  },
}));

import { recordManualBodyWeight } from '@/lib/healthWeights';

const at = new Date('2026-11-04T15:00:20.000Z');
beforeEach(() => {
  vi.useFakeTimers();
  server.rows.clear();
  server.tries = 0;
  server.drops = [];
});
afterEach(() => vi.useRealTimers());

describe('saving a weigh-in through a dropped connection', () => {
  it.each(['lost', 'answer lost'] as const)('is saved once when the first try is %s', async (drop) => {
    server.drops = [drop];
    const saving = recordManualBodyWeight('user-1', 81.4, at);
    await vi.advanceTimersByTimeAsync(9_000);
    await expect(saving).resolves.toMatchObject({ kilograms: 81.4, external_id: 'manual:2026-11-04T15:00' });
    expect(server.tries).toBe(2);
    expect([...server.rows.values()]).toHaveLength(1);
  });

  it('gives the sheet back within 20 seconds, in words about a weigh-in', async () => {
    server.drops = ['lost', 'lost'];
    const failed = recordManualBodyWeight('user-1', 81.4, at).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await Promise.race([failed, 'still waiting'])).toBe('Could not save that weigh-in. Check your connection and try again.');
    expect(server.tries).toBe(2);
  });

  it('passes on a refusal without trying again', async () => {
    server.drops = ['refused'];
    await expect(recordManualBodyWeight('user-1', 81.4, at)).rejects.toThrow('Not allowed');
    expect(server.tries).toBe(1);
  });
});
