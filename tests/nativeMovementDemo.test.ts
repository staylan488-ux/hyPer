// @vitest-environment happy-dom
import { act, createElement, useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { movementHowTo } from '@/lib/movementHowTo';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { testPage } from './helpers/testPage';

// "How to do it" with its animation: one tap is one rep, everything that takes
// the screen away stops it, and a folded section loads nothing. A lift this
// binary can draw live is drawn in place of the movie.

type Props = Record<string, unknown> & { children?: ReactNode };
type Player = { events: Map<string, (payload?: unknown) => void>; calls: string[]; released: boolean } & Record<string, unknown>;

const root = testPage();
const HOW = movementHowTo({ name: 'Lat Pulldown', equipment: 'cable' })!;
let host: HTMLDivElement;
let players: Player[];
let dark = false;
/** What the phone tells the open screen, as its own hooks do. */
const phone = create(() => ({ focused: true, reduceMotion: false }));
const tell = (change: Partial<ReturnType<typeof phone.getState>>) => act(async () => phone.setState(change));
let foreground: (state: string) => void;
let box = { top: 100, bottom: 280 };
const announce = vi.fn();

const Box = ({ children }: Props) => createElement('div', null, children);
const Text = ({ children }: Props) => createElement('p', null, children);
const Empty = () => null;

function makePlayer(source: number, setup: (player: Player) => void): Player {
  const calls: string[] = [];
  const player: Player = { source, events: new Map(), calls, released: false, play: () => calls.push('play'), pause: () => calls.push('pause') };
  setup(player);
  players.push(player);
  return player;
}

/** One player for as long as the rep is on screen, as expo-video's own hook keeps it. */
function useVideoPlayer(source: number, setup: (player: Player) => void): Player {
  const [player] = useState(() => makePlayer(source, setup));
  useEffect(() => () => { player.released = true; }, [player]);
  return player;
}

let Section: (props: Props) => ReactNode;
/** What the live view was last given, or null while it is not on screen. */
let lift: Record<string, unknown> | null = null;
/** An older binary has no live view. */
let hasLive = true;
const tap = vi.fn();

function Lift(props: Props) {
  useEffect(() => { lift = props; });
  useEffect(() => () => { lift = null; }, []);
  return createElement('canvas');
}

function load() {
  const { MovementDemo } = loadNativeModule<{ MovementDemo: unknown }>('components/MovementDemo.tsx', {
    expo: { useEventListener: (player: Player, name: string, listener: (payload?: unknown) => void) => { player.events.set(name, listener); } },
    'expo-image': { Image: ({ source }: Props) => createElement('img', { alt: '', 'data-still': source as number }) },
    'expo-router': { useIsFocused: () => phone((state) => state.focused) },
    'expo-video': { useVideoPlayer, VideoView: ({ onFirstFrameRender }: Props) => createElement('video', { onClick: onFirstFrameRender as () => void }) },
    'react-native': {
      AppState: { addEventListener: (_name: string, listener: (state: string) => void) => { foreground = listener; return { remove: () => undefined }; } },
      StyleSheet: { absoluteFill: {} }, useWindowDimensions: () => ({ height: 800 }),
      View: ({ children, ref, style }: Props) => {
        if (ref && typeof ref === 'object') (ref as { current: unknown }).current = { getBoundingClientRect: () => box };
        const layers = [style].flat() as { opacity?: number }[];
        return createElement('div', { 'data-opacity': layers.find((layer) => layer?.opacity !== undefined)?.opacity }, children);
      },
    },
    '~/lib/accessibility': { ...silentAccessibility, useReduceMotion: () => phone((state) => state.reduceMotion) },
  }, { compile: true });
  const live = loadNativeModule<Record<string, unknown>>('components/LiveLift.tsx', {
    'expo-router': { useIsFocused: () => phone((state) => state.focused) },
    'react-native': { StyleSheet: { absoluteFill: {} }, View: Box },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics: { tap } },
    '~/theme/blanc': { useBlancTheme: () => ({ dark, contrast: false, c: { ink: 'ink', hairline: 'line' } }) },
    '../../modules/hyper-glass-field': { HyperLiftView: hasLive ? Lift : null, LIFT_LINE_HEIGHT: 44 },
  }, { compile: true });
  ({ HowToSection: Section } = loadNativeModule<{ HowToSection: typeof Section }>('components/HowToSection.tsx', {
    'expo-symbols': { SymbolView: Empty }, 'react-native': { View: Box }, 'react-native-reanimated': { default: { View: Box }, FadeIn: { duration: () => ({}) } },
    '~/lib/accessibility': { ...silentAccessibility, announce },
    '~/lib/demoMedia': { DEMO_MEDIA: Object.fromEntries(['lat-pulldown', 'barbell-back-squat'].map((slug) => [slug, { light: { still: 1, movie: 2 }, dark: { still: 3, movie: 4 } }])) },
    '~/theme/blanc': { space: {}, useBlanc: () => ({}), useBlancTheme: () => ({ dark }) },
    './BlancText': { BlancText: Text },
    './Capsule': { Capsule: ({ title, accessibilityLabel, onPress }: Props) => createElement('button', { 'aria-label': accessibilityLabel as string, onClick: onPress as () => void }, title as string) },
    './LiveLift': live,
    './MovementDemo': { MovementDemo },
    './Section': { Section: ({ fold, accessory, children }: Props) => createElement('section', null, createElement('h2', { onClick: (fold as { onToggle: () => void }).onToggle }), accessory as ReactNode, children) },
  }, { compile: true }));
}

let open = true;
let demo: { slug: string } | null = { slug: 'lat-pulldown' };
const toggle = () => { open = !open; };
const draw = () => act(async () => root.render(createElement(Section, { how: HOW, name: 'Lat Pulldown', demo, fold: { open, toggle } })));
const button = () => host.querySelector('button');
const press = () => act(async () => button()!.click());
const send = (event: string, payload?: unknown) => act(async () => players.at(-1)!.events.get(event)!(payload));
const isStill = () => {
  expect(host.querySelector('video')).toBeNull();
  expect(players.every((player) => player.released)).toBe(true);
};

beforeEach(() => {
  [players, dark, open, demo, box] = [[], false, true, { slug: 'lat-pulldown' }, { top: 100, bottom: 280 }];
  [lift, hasLive] = [null, true];
  phone.setState({ focused: true, reduceMotion: false });
  host = root.mount();
  load();
});
afterEach(root.unmount);

describe('the animation in How to do it', () => {
  it('opens on the still, with its words, and never plays by itself', async () => {
    await draw();
    expect(host.querySelector('img')?.dataset.still).toBe('1');
    expect(button()?.textContent).toBe('Play');
    expect(button()?.getAttribute('aria-label')).toBe('Play one rep, Lat Pulldown');
    for (const line of [HOW.setup, HOW.rep, HOW.why]) expect(host.textContent).toContain(line);
    expect(players).toHaveLength(0);
  });

  it('plays one rep, pauses, resumes, and lets the player go at the end', async () => {
    await draw();
    await press();
    const [player] = players;
    expect(player.source).toBe(2);
    expect(player.calls).toEqual(['play']);
    expect(button()?.textContent).toBe('Pause');
    await press();
    expect(player.calls).toEqual(['play', 'pause']);
    expect(button()?.getAttribute('aria-label')).toBe('Resume');
    await press();
    expect(player.calls).toEqual(['play', 'pause', 'play']);
    await send('playToEnd');
    expect(button()?.getAttribute('aria-label')).toBe('Replay one rep, Lat Pulldown');
    isStill();
    await press();
    expect(players).toHaveLength(2);
  });

  it('is silent, leaves music and the screen’s sleep alone, and never repeats', async () => {
    await draw();
    await press();
    expect(players[0]).toMatchObject({ loop: false, muted: true, audioMixingMode: 'mixWithOthers', keepScreenOnWhilePlaying: false, staysActiveInBackground: false, showNowPlayingNotification: false, allowsExternalPlayback: false });
  });

  it('shows the movie only once its first frame is drawn', async () => {
    await draw();
    await press();
    const layer = () => host.querySelector('video')!.parentElement!.dataset.opacity;
    expect(layer()).toBe('0');
    await act(async () => host.querySelector('video')!.click());
    expect(layer()).toBe('1');
  });

  it.each([
    ['another screen covers it', async () => { await tell({ focused: false }); await tell({ focused: true }); }],
    ['the phone locks or the app is left', async () => { await act(async () => foreground('inactive')); await act(async () => foreground('active')); }],
    ['it scrolls out of sight', async () => { box = { top: -300, bottom: -20 }; await send('timeUpdate'); }],
    ['Reduce Motion is turned on', () => tell({ reduceMotion: true })],
    ['the phone turns dark', async () => { dark = true; await draw(); }],
  ])('goes back to the still when %s, and does not start again', async (_when, happen) => {
    await draw();
    await press();
    await happen();
    isStill();
    expect(button()?.textContent).toBe('Play');
    expect(players).toHaveLength(1);
  });

  it('keeps playing while any of it can be seen', async () => {
    await draw();
    await press();
    box = { top: -100, bottom: 80 };
    await send('timeUpdate');
    expect(button()?.textContent).toBe('Pause');
  });

  it('plays under Reduce Motion for someone who asks', async () => {
    phone.setState({ reduceMotion: true });
    await draw();
    await press();
    expect(button()?.textContent).toBe('Pause');
    expect(players[0].calls).toEqual(['play']);
  });

  it('folds away whole, and opens again on the still', async () => {
    await draw();
    await press();
    await act(async () => host.querySelector('h2')!.click());
    await draw();
    isStill();
    expect(host.querySelector('img')).toBeNull();
    expect(button()).toBeNull();
    await act(async () => host.querySelector('h2')!.click());
    await draw();
    expect(button()?.textContent).toBe('Play');
    expect(players).toHaveLength(1);
  });

  it('keeps the picture and the words when a movie cannot play, and offers it again', async () => {
    await draw();
    await press();
    await send('statusChange', { status: 'readyToPlay' });
    expect(button()?.textContent).toBe('Pause');
    await send('statusChange', { status: 'error' });
    isStill();
    expect(host.querySelector('img')).not.toBeNull();
    expect(button()?.textContent).toBe('Retry');
    expect(announce).toHaveBeenCalledOnce();
    await press();
    expect(players).toHaveLength(2);
  });

  it('is only the words for a movement with no animation', async () => {
    demo = null;
    await draw();
    expect(button()).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain(HOW.setup);
  });
});

describe('a lift drawn live', () => {
  const send3D = (event: 'onTap' | 'onEnd' | 'onStop' | 'onFail') => act(async () => (lift![event] as () => void)());
  beforeEach(() => { demo = { slug: 'barbell-back-squat' }; });

  it('takes the place of the movie, still until it is asked to play', async () => {
    await draw();
    expect(lift).toMatchObject({ lift: 'barbell-back-squat', playing: false, active: true, light: true });
    expect(host.querySelector('img')).toBeNull();
    expect(button()?.textContent).toBe('Play');
  });

  it('plays and pauses from the button and from a tap on it', async () => {
    await draw();
    await press();
    expect(lift!.playing).toBe(true);
    expect(button()?.textContent).toBe('Pause');
    await send3D('onTap');
    expect(lift!.playing).toBe(false);
    expect(tap).toHaveBeenCalledOnce();
    await send3D('onTap');
    expect(lift!.playing).toBe(true);
    expect(players).toHaveLength(0);
  });

  it('is one rep, and offers it again', async () => {
    await draw();
    await press();
    await send3D('onEnd');
    expect(lift!.playing).toBe(false);
    expect(button()?.textContent).toBe('Replay');
    // Moved back through by hand, it plays on from there.
    await send3D('onStop');
    expect(button()?.textContent).toBe('Play');
  });

  it('knows when another page is over it, and does not start again by itself', async () => {
    await draw();
    await press();
    await tell({ focused: false });
    expect(lift!.active).toBe(false);
    await send3D('onStop');
    await tell({ focused: true });
    expect(lift).toMatchObject({ active: true, playing: false });
  });

  it('leaves the picture and the words where it cannot be drawn', async () => {
    await draw();
    await send3D('onFail');
    expect(lift).toBeNull();
    expect(host.querySelector('img')).not.toBeNull();
    expect(host.textContent).toContain(HOW.setup);
    expect(announce).toHaveBeenCalled();
  });

  it('is the movie in an older binary', async () => {
    hasLive = false;
    load();
    await draw();
    expect(lift).toBeNull();
    expect(host.querySelector('img')).not.toBeNull();
  });
});
