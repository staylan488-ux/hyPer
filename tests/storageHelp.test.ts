import { expect, it, vi } from 'vitest';
import { loadNativeModule } from './helpers/loadNativeModule';

const message = 'This account has reached its storage limit for program days. Email support@thehyper.app for help keeping your history.';
const url = 'https://project.test/rest/v1/rpc/save_split_snapshot';

function setup() {
  const alert = vi.fn();
  const openURL = vi.fn().mockResolvedValue(true);
  const { withStorageHelp } = loadNativeModule<{ withStorageHelp: (inner: typeof fetch) => typeof fetch }>(
    'platform/storageHelp.ts', { 'react-native': { Alert: { alert }, Linking: { openURL }, AppState: { currentState: 'active' } } },
  );
  const inner = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: '23514', message }, { status: 400 }));
  return { send: withStorageHelp(inner), inner, alert, openURL };
}

it('explains what filled up, offers help once and preserves the response for the save', async () => {
  const { alert, send, openURL } = setup();
  const replies = await Promise.all([send(url), send(url)]);
  for (const reply of replies) expect(await reply.json()).toEqual({ code: '23514', message });
  await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  expect(alert.mock.calls[0][1]).toBe(message);
  expect(openURL).not.toHaveBeenCalled();
  alert.mock.calls[0][2][1].onPress();
  expect(openURL).toHaveBeenCalledWith('mailto:support@thehyper.app');
});

it('leaves unrelated refusals and the sign-in service alone', async () => {
  const { alert, send, inner } = setup();
  inner.mockResolvedValueOnce(Response.json({ code: '23514', message: 'Other check' }, { status: 400 }));
  await (await send(url)).json();
  await (await send('https://project.test/auth/v1/token')).json();
  expect(alert).not.toHaveBeenCalled();
});
