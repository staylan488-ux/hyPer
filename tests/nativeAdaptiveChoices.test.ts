import { describe, expect, it, vi } from 'vitest';

import { loadNativeModule } from './helpers/loadNativeModule';

type Option = { options: string[]; cancelButtonIndex: number; destructiveButtonIndex: number };
type Page = { config: Option; choose: (index: number) => void };
type Choices = {
  presentChoices: (options: Option, choose: Page['choose'], over?: boolean) => void;
  currentChoices: () => Page | undefined;
  resolveChoices: (page: Page, index?: number) => void;
};

function open(over?: boolean) {
  const push = vi.fn();
  const showActionSheetWithOptions = vi.fn();
  const module = loadNativeModule<Choices>('lib/choices.ts', {
    './adaptive': { adaptive: true },
    'expo-router': { router: { push } },
    'react-native': { Keyboard: { dismiss: vi.fn() }, ActionSheetIOS: { showActionSheetWithOptions } },
  });
  const choose = vi.fn();
  module.presentChoices({ options: ['Save', 'Delete', 'Cancel'], cancelButtonIndex: 2, destructiveButtonIndex: 1 }, choose, over);
  const page = module.currentChoices()!;
  return { module, page, choose, push, showActionSheetWithOptions };
}

describe('Adaptive choice pages', () => {
  it('pushes a full page without putting user content into a link and preserves the chosen index once', () => {
    const { module, page, choose, push, showActionSheetWithOptions } = open();
    expect(push).toHaveBeenCalledWith('/choices');
    expect(showActionSheetWithOptions).not.toHaveBeenCalled();
    module.resolveChoices(page, 0);
    module.resolveChoices(page, 1);
    expect(choose).toHaveBeenCalledExactlyOnceWith(0);
    expect(module.currentChoices()).toBeUndefined();
  });

  it('says when it is asked over a full-screen page, which would otherwise cover it', () => {
    expect(open(true).push).toHaveBeenCalledWith('/choices?over=1');
  });

  it('treats swipe-back as Cancel and never dispatches the destructive choice', () => {
    const { module, page, choose } = open();
    module.resolveChoices(page);
    expect(choose).toHaveBeenCalledExactlyOnceWith(2);
  });
});
