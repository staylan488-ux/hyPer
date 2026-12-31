import { Alert, AppState, Linking } from 'react-native';

// Some writes happen in the background, or their screen only has a retry
// indicator. Explain a full account consistently, without consuming the SDK's
// response or opening an alert for each row of a batch.
export function withStorageHelp(send: typeof fetch): typeof fetch {
  let quietUntil = 0;

  async function check(response: Response) {
    const { code, message } = await response.clone().json();
    if (code !== '23514' || typeof message !== 'string'
      || !/^This account has reached its storage limit for [a-z -]+\. Email support@thehyper\.app for help keeping your history\.$/.test(message)) return;
    if (Date.now() < quietUntil || AppState.currentState !== 'active') return;
    quietUntil = Date.now() + 30_000;
    Alert.alert('Storage limit reached', message, [
      { text: 'OK', style: 'cancel' },
      {
        text: 'Email support',
        onPress: () => void Linking.openURL('mailto:support@thehyper.app').catch(() => {
          Alert.alert('Email support', 'Write to support@thehyper.app from your email app.');
        }),
      },
    ]);
  }

  return async (input, init) => {
    const reply = await send(input, init);
    if (reply.status === 400) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/rest/v1/')) void check(reply).catch(() => { /* Keep the original error path. */ });
    }
    return reply;
  };
}
