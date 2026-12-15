import { describe, expect, it, vi } from 'vitest';

import { createDeleteAccountHandler, listFilesUnder, removeFilesUnder, type DeleteAccountServices, type StorageEntry } from '../supabase/functions/delete-account/handler';

const USER = '11111111-1111-4111-8111-111111111111';

function services(overrides: Partial<DeleteAccountServices> = {}) {
  const steps: string[] = [];
  const base: DeleteAccountServices = {
    authenticate: vi.fn(async (token: string) => (token === 'good-token' ? USER : null)),
    whoopAccess: vi.fn(async (id: string) => { steps.push(`whoop-token:${id}`); return 'whoop-access'; }),
    revokeWhoop: vi.fn(async (access: string) => { steps.push(`whoop:${access}`); }),
    removeFoodRecords: vi.fn(async (id: string) => { steps.push(`food:${id}`); }),
    deleteUser: vi.fn(async (id: string) => { steps.push(`user:${id}`); }),
    log: vi.fn(),
  };
  return { steps, services: { ...base, ...overrides } };
}

const post = (token?: string) =>
  new Request('https://example.invalid/functions/v1/delete-account', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

describe('delete-account function', () => {
  it('deletes the signed-in account after the food records, and tells WHOOP only once it is gone', async () => {
    const { steps, services: s } = services();
    const response = await createDeleteAccountHandler(s)(post('good-token'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(steps).toEqual([`whoop-token:${USER}`, `food:${USER}`, `user:${USER}`, 'whoop:whoop-access']);
  });

  it('leaves WHOOP connected when the account was not deleted', async () => {
    for (const failing of ['removeFoodRecords', 'deleteUser'] as const) {
      const { services: s } = services({ [failing]: vi.fn(async () => { throw new Error('down'); }) });
      const response = await createDeleteAccountHandler(s)(post('good-token'));
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(s.revokeWhoop).not.toHaveBeenCalled();
    }
  });

  it('tells WHOOP nothing for an account that never connected it, and deletes when the token cannot be read', async () => {
    const never = services({ whoopAccess: vi.fn(async () => null) });
    expect((await createDeleteAccountHandler(never.services)(post('good-token'))).status).toBe(200);
    expect(never.services.revokeWhoop).not.toHaveBeenCalled();
    const unread = services({ whoopAccess: vi.fn(async () => { throw new Error('read failed'); }) });
    expect((await createDeleteAccountHandler(unread.services)(post('good-token'))).status).toBe(200);
    expect(unread.services.deleteUser).toHaveBeenCalledOnce();
    expect(unread.services.revokeWhoop).not.toHaveBeenCalled();
  });

  it('only ever deletes the account the token belongs to', async () => {
    const { services: s } = services();
    const handler = createDeleteAccountHandler(s);
    for (const request of [post(), post('bad-token'), new Request('https://example.invalid', { method: 'POST', headers: { Authorization: 'good-token' } })]) {
      const response = await handler(request);
      expect(response.status).toBe(401);
    }
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect(s.revokeWhoop).not.toHaveBeenCalled();
  });

  it('answers CORS preflight and refuses other methods', async () => {
    const { services: s } = services();
    const handler = createDeleteAccountHandler(s);
    expect((await handler(new Request('https://example.invalid', { method: 'OPTIONS' }))).status).toBe(200);
    expect((await handler(new Request('https://example.invalid', { method: 'GET', headers: { Authorization: 'Bearer good-token' } }))).status).toBe(405);
    expect(s.deleteUser).not.toHaveBeenCalled();
  });

  it('still deletes the account when WHOOP revocation fails', async () => {
    const { steps, services: s } = services({
      revokeWhoop: vi.fn(async () => { throw new Error('WHOOP down'); }),
    });
    s.deleteUser = vi.fn(async (id: string) => { steps.push(`user:${id}`); });
    const response = await createDeleteAccountHandler(s)(post('good-token'));
    expect(response.status).toBe(200);
    expect(steps).toEqual([`whoop-token:${USER}`, `food:${USER}`, `user:${USER}`]);
    expect(s.log).toHaveBeenCalledTimes(1);
  });

  it('keeps the account available to retry when food cleanup fails', async () => {
    const { services: s } = services({ removeFoodRecords: vi.fn().mockRejectedValueOnce(new Error('storage down')).mockResolvedValue(undefined) });
    const handler = createDeleteAccountHandler(s);
    const failed = await handler(post('good-token'));
    expect(failed.status).toBe(503);
    expect(await failed.json()).not.toHaveProperty('ok');
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect((await handler(post('good-token'))).status).toBe(200);
    expect(s.removeFoodRecords).toHaveBeenCalledTimes(2);
    expect(s.deleteUser).toHaveBeenCalledOnce();
  });

  it('never reports success when the account itself was not deleted', async () => {
    const { services: s } = services({ deleteUser: vi.fn(async () => { throw new Error('Database error deleting user'); }) });
    const response = await createDeleteAccountHandler(s)(post('good-token'));
    expect(response.status).toBe(500);
    expect(await response.json()).not.toHaveProperty('ok');
  });

  it('says to try again when the sign-in check itself fails', async () => {
    const { services: s } = services({ authenticate: vi.fn(async () => { throw new Error('timeout'); }) });
    const response = await createDeleteAccountHandler(s)(post('good-token'));
    expect(response.status).toBe(503);
    expect(s.deleteUser).not.toHaveBeenCalled();
  });

  it('parallelizes pre-delete reads/cleanup and post-delete revocations while preserving the deleteUser barrier', async () => {
    let preActive = 0;
    let prePeak = 0;
    let postActive = 0;
    let postPeak = 0;
    let deleted = false;
    let preFinishedBeforeDelete = false;
    let postStartedOnlyAfterDelete = true;

    const bump = async (kind: 'pre' | 'post') => {
      if (kind === 'pre') {
        preActive += 1;
        prePeak = Math.max(prePeak, preActive);
      } else {
        if (!deleted) postStartedOnlyAfterDelete = false;
        postActive += 1;
        postPeak = Math.max(postPeak, postActive);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (kind === 'pre') preActive -= 1;
      else postActive -= 1;
    };

    const { services: s } = services({
      whoopAccess: vi.fn(async () => { await bump('pre'); return 'whoop-access'; }),
      appleRefreshToken: vi.fn(async () => { await bump('pre'); return 'apple-refresh'; }),
      removeFoodRecords: vi.fn(async () => { await bump('pre'); }),
      deleteUser: vi.fn(async () => {
        preFinishedBeforeDelete = preActive === 0;
        deleted = true;
      }),
      revokeWhoop: vi.fn(async () => { await bump('post'); }),
      revokeApple: vi.fn(async () => { await bump('post'); }),
    });

    const response = await createDeleteAccountHandler(s)(post('good-token'));
    expect(response.status).toBe(200);
    expect(prePeak).toBe(3);
    expect(preFinishedBeforeDelete).toBe(true);
    expect(postStartedOnlyAfterDelete).toBe(true);
    expect(postPeak).toBe(2);
  });
});

describe('listing the food records to remove', () => {
  it('walks every day and kind folder under the account', async () => {
    const tree: Record<string, StorageEntry[]> = {
      [`food-v1/${USER}`]: [{ name: '2026-11-07', id: null }, { name: '2026-11-08', id: null }],
      [`food-v1/${USER}/2026-11-07`]: [{ name: 'claims', id: null }, { name: 'results', id: null }],
      [`food-v1/${USER}/2026-11-07/claims`]: [{ name: 'a.json', id: '1' }],
      [`food-v1/${USER}/2026-11-07/results`]: [{ name: 'a.json', id: '2' }],
      [`food-v1/${USER}/2026-11-08`]: [{ name: 'slots', id: null }],
      [`food-v1/${USER}/2026-11-08/slots`]: [{ name: '0.json', id: '3' }, { name: '1.json', id: '4' }],
    };
    const files = await listFilesUnder(async (prefix) => tree[prefix] ?? [], `food-v1/${USER}/`);
    expect(files.sort()).toEqual([
      `food-v1/${USER}/2026-11-07/claims/a.json`,
      `food-v1/${USER}/2026-11-07/results/a.json`,
      `food-v1/${USER}/2026-11-08/slots/0.json`,
      `food-v1/${USER}/2026-11-08/slots/1.json`,
    ]);
  });

  it('reads past the first page of a big folder', async () => {
    const all = Array.from({ length: 5 }, (_, index) => ({ name: `${index}.json`, id: String(index) }));
    const list = vi.fn(async (_prefix: string, offset: number) => all.slice(offset, offset + 2));
    const files = await listFilesUnder(list, 'food-v1/x', 2);
    expect(files).toHaveLength(5);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('finds nothing for an account that never analysed food', async () => {
    expect(await listFilesUnder(async () => [], `food-v1/${USER}`)).toEqual([]);
  });

  it('does not certify a partial sweep after another deleter shrinks a page and crashes', async () => {
    const prefix = `food-v1/${USER}`;
    const folder = `${prefix}/results`;
    const remaining = new Set(Array.from({ length: 8 }, (_, i) => `${i}.json`));
    let interrupted = false;
    const list = async (path: string, offset: number): Promise<StorageEntry[]> => {
      if (path === prefix) return remaining.size ? [{ name: 'results', id: null }] : [];
      if (offset === 3 && !interrupted) {
        remaining.delete('0.json');
        interrupted = true;
      }
      return [...remaining].slice(offset, offset + 3).map((name) => ({ name, id: name }));
    };
    const remove = async (paths: string[]) => { for (const path of paths) remaining.delete(path.slice(folder.length + 1)); };
    const { services: s } = services({ removeFoodRecords: () => removeFilesUnder(list, remove, prefix, 3) });
    const handler = createDeleteAccountHandler(s);
    expect((await handler(post('good-token'))).status).toBe(503);
    expect([...remaining]).toEqual(['3.json']);
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect((await handler(post('good-token'))).status).toBe(200);
    expect(remaining.size).toBe(0);
    expect(s.deleteUser).toHaveBeenCalledOnce();
  });

  it('counts files, not folders: a day folder still listed with nothing in it does not block deletion', async () => {
    const prefix = `food-v1/${USER}`;
    const files = new Set([`${prefix}/2026-11-01/results/a.json`]);
    const list = async (path: string): Promise<StorageEntry[]> => {
      if (path === prefix) return [{ name: '2026-11-01', id: null }];
      if (path === `${prefix}/2026-11-01`) return [{ name: 'results', id: null }];
      return [...files].filter((file) => file.startsWith(`${path}/`)).map((file) => ({ name: file.slice(path.length + 1), id: file }));
    };
    await expect(removeFilesUnder(list, async (paths) => { for (const path of paths) files.delete(path); }, prefix)).resolves.toBeUndefined();
    expect(files.size).toBe(0);
  });

  it('fails closed if the final root read fails, even after every remove succeeded', async () => {
    const list = vi.fn().mockResolvedValueOnce([{ name: 'one.json', id: '1' }]).mockRejectedValueOnce(new Error('list failed'));
    const remove = vi.fn(async () => {});
    await expect(removeFilesUnder(list, remove, 'food-v1/x')).rejects.toThrow('list failed');
    expect(remove).toHaveBeenCalledWith(['food-v1/x/one.json']);
  });
});
