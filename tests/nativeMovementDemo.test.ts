// @vitest-environment happy-dom
import { act, createElement, useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { movementHowTo } from '@/lib/movementHowTo';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { testPage } from './helpers/testPage';

// "How to do it" with its lift, drawn live: one tap is one rep, nothing starts by
// itself, a picture stands there until the phone has drawn it, and a folded
// section loads nothing. What the view itself does is in HyperLiftModule.swift.

type Props = Record<string, unknown> & { children?: ReactNode };

const root = testPage();
const HOW = movementHowTo({ name: 'Lat Pulldown', equipment: 'cable' })!;
let host: HTMLDivElement;
/** What the phone tells the open screen, as its own hooks do. */
const phone = create(() => ({ focused: true, dark: false }));
const tell = (change: { focused?: boolean; dark?: boolean }) => act(async () => phone.setState(change));
const [announce, tap] = [vi.fn(), vi.fn()];

const Box = ({ children }: Props) => createElement('div', null, children);
const Text = ({ children }: Props) => createElement('p', null, children);
const Empty = () => null;

let Section: (props: Props) => ReactNode;
/** What the live view was last given, or null while it is not on screen. */
let lift: Record<string, unknown> | null = null;
let lifts = 0;

function Lift(props: Props) {
  useEffect(() => { lift = props; });
  useEffect(() => { lifts++; return () => { lift = null; }; }, []);
  return createElement('canvas');
}

/** A phone without Metal, or an older binary, has no live view. */
function load(hasLive = true) {
  const live = loadNativeModule<Record<string, unknown>>('components/LiveLift.tsx', {
    'expo-image': { Image: ({ source }: Props) => createElement('img', { alt: '', 'data-still': source as number }) },
    'expo-router': { useIsFocused: () => phone((state) => state.focused) },
    'react-native': { StyleSheet: { absoluteFill: {} }, View: Box },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/demoStills': { DEMO_STILLS: { 'lat-pulldown': { light: 1, dark: 2 } } },
    '~/lib/haptics': { haptics: { tap } },
    '~/theme/blanc': { useBlancTheme: () => ({ dark: phone((state) => state.dark), contrast: false, c: { ink: 'ink', hairline: 'line' } }) },
    '../../modules/hyper-glass-field': { HyperLiftView: hasLive ? Lift : null, LIFT_LINE_HEIGHT: 44 },
  }, { compile: true });
  ({ HowToSection: Section } = loadNativeModule<{ HowToSection: typeof Section }>('components/HowToSection.tsx', {
    'expo-symbols': { SymbolView: Empty }, 'react-native': { View: Box }, 'react-native-reanimated': { default: { View: Box }, FadeIn: { duration: () => ({}) } },
    '~/lib/accessibility': { ...silentAccessibility, announce },
    '~/theme/blanc': { space: {}, useBlanc: () => ({}) },
    './BlancText': { BlancText: Text },
    './Capsule': { Capsule: ({ title, accessibilityLabel, onPress }: Props) => createElement('button', { 'aria-label': accessibilityLabel as string, onClick: onPress as () => void }, title as string) },
    './LiveLift': live,
    './Section': { Section: ({ fold, accessory, children }: Props) => createElement('section', null, createElement('h2', { onClick: (fold as { onToggle: () => void }).onToggle }), accessory as ReactNode, children) },
  }, { compile: true }));
}

let open = true;
let demo: { slug: string } | null = { slug: 'lat-pulldown' };
const toggle = () => { open = !open; };
const draw = () => act(async () => root.render(createElement(Section, { how: HOW, name: 'Lat Pulldown', demo, fold: { open, toggle } })));
const button = () => host.querySelector('button');
const press = () => act(async () => button()!.click());
const still = () => host.querySelector('img')?.dataset.still ?? null;
const send = (event: 'onReady' | 'onTap' | 'onEnd' | 'onStop' | 'onFail') => act(async () => (lift![event] as () => void)());

beforeEach(() => {
  [open, demo, lift, lifts] = [true, { slug: 'lat-pulldown' }, null, 0];
  phone.setState({ focused: true, dark: false });
  vi.clearAllMocks();
  host = root.mount();
  load();
});
afterEach(root.unmount);

describe('the lift in How to do it', () => {
  it('opens still, with its words, and never plays by itself', async () => {
    await draw();
    expect(lift).toMatchObject({ lift: 'lat-pulldown', playing: false, active: true, light: true });
    expect(button()?.textContent).toBe('Play');
    expect(button()?.getAttribute('aria-label')).toBe('Play one rep, Lat Pulldown');
    for (const line of [HOW.setup, HOW.rep, HOW.why]) expect(host.textContent).toContain(line);
  });

  it('has its first moment there as a picture until it is drawn', async () => {
    await draw();
    expect(still()).toBe('1');
    await tell({ dark: true });
    expect(still()).toBe('2');
    expect(lift!.revealed).toBe(false);
    await send('onReady');
    // Never both, or its glass would flash, and never neither.
    expect([still(), lift!.revealed]).toEqual([null, true]);
  });

  it('plays and pauses from the button and from a tap on it', async () => {
    await draw();
    await press();
    expect(lift!.playing).toBe(true);
    expect(button()?.textContent).toBe('Pause');
    await send('onTap');
    expect(lift!.playing).toBe(false);
    expect(tap).toHaveBeenCalledOnce();
    await send('onTap');
    expect(lift!.playing).toBe(true);
  });

  it('is one rep, and offers it again', async () => {
    await draw();
    await press();
    await send('onEnd');
    expect(lift!.playing).toBe(false);
    expect(button()?.getAttribute('aria-label')).toBe('Replay one rep, Lat Pulldown');
    // Moved back through by hand, it plays on from there.
    await send('onStop');
    expect(button()?.textContent).toBe('Play');
  });

  it('knows when another page is over it, and does not start again by itself', async () => {
    await draw();
    await press();
    await tell({ focused: false });
    expect(lift!.active).toBe(false);
    await send('onStop');
    await tell({ focused: true });
    expect(lift).toMatchObject({ active: true, playing: false });
  });

  it('plays on when the phone turns dark', async () => {
    await draw();
    await send('onReady');
    await press();
    await tell({ dark: true });
    expect(lift).toMatchObject({ playing: true, light: false });
    expect(still()).toBeNull();
  });

  it('folds away whole, and opens again still', async () => {
    await draw();
    await press();
    await act(async () => host.querySelector('h2')!.click());
    await draw();
    expect([lift, still(), button()]).toEqual([null, null, null]);
    await act(async () => host.querySelector('h2')!.click());
    await draw();
    expect(button()?.textContent).toBe('Play');
    expect(lift!.playing).toBe(false);
  });

  it('keeps the picture and the words when it cannot be drawn, and offers it again', async () => {
    await draw();
    await send('onReady');
    await send('onFail');
    expect(lift).toBeNull();
    expect(still()).toBe('1');
    expect(host.textContent).toContain(HOW.setup);
    expect(button()?.textContent).toBe('Retry');
    expect(announce).toHaveBeenCalledOnce();
    await press();
    expect(lift!.playing).toBe(true);
    expect(lifts).toBe(2);
  });

  it('is the picture alone where the phone cannot draw it at all', async () => {
    load(false);
    await draw();
    expect(still()).toBe('1');
    expect(button()).toBeNull();
    expect(host.textContent).toContain(HOW.setup);
  });

  it('is only the words for a movement with no animation', async () => {
    demo = null;
    await draw();
    expect([lift, still(), button()]).toEqual([null, null, null]);
    expect(host.textContent).toContain(HOW.setup);
  });
});
