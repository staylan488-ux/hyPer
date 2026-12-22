import { router } from 'expo-router';
import { ActionSheetIOS, Keyboard, type ActionSheetIOSOptions } from 'react-native';

import { adaptive } from './adaptive';

type Request = { config: ActionSheetIOSOptions; choose: (index: number) => void };
let request: Request | undefined;

/** `over`: asked from a full-screen page (a run), which an ordinary page would open underneath. */
export function presentChoices(config: ActionSheetIOSOptions, choose: Request['choose'], over = false) {
  if (!adaptive) return ActionSheetIOS.showActionSheetWithOptions(config, choose);
  if (request) return;
  Keyboard.dismiss();
  request = { config, choose };
  router.push(over ? '/choices?over=1' : '/choices');
}

export function currentChoices() {
  return request;
}

// Resolve once, after the page leaves. The callback may open a camera,
// confirmation or another page. A back swipe is the same as Cancel.
export function resolveChoices(page: Request, index?: number) {
  if (page !== request) return;
  request = undefined;
  page.choose(index ?? page.config.cancelButtonIndex ?? -1);
}
