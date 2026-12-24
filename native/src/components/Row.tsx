import { SymbolView } from 'expo-symbols';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { speak, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { HoldMenu, hasHoldMenu, menuAccessibility, showActionSheet, type MenuAction } from './HoldMenu';
import { closeOpenSwipeRow, useSwipeActions } from './SwipeRow';

/**
 * A detail line in parts, read as one line joined by " · " ("60 g · 8 g
 * protein · 7:30 AM · Estimate"). On one line only the first part is cut
 * short, so the rest (a time, a word that changes how the figure reads)
 * always shows whole.
 */
export type DetailParts = readonly [shrinks: string, ...whole: string[]];

/** A detail's words as one line, as it reads at the large sizes and to VoiceOver. */
function detailLine(detail: string | DetailParts | undefined): string | undefined {
  return typeof detail === 'string' || detail === undefined ? detail : detail.filter(Boolean).join(' · ');
}

type RowProps = {
  title: string;
  /** The quiet line under the title: words, or parts whose first is the one cut short. */
  detail?: string | DetailParts;
  /** A small mark before the detail line, such as the live dot. */
  detailMark?: ReactNode;
  value?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  /** Finished or secondary rows read in graphite. */
  quiet?: boolean;
  /** A row that removes something (Sign out, Disconnect) reads in red. */
  destructive?: boolean;
  /** A row among form fields (Unit, Add to): 52 pt, title and value in body like a FieldRow's. */
  form?: boolean;
  onPress?: () => void;
  /**
   * What a hold offers: iOS's context menu, lifting the row. Each item is
   * also a VoiceOver action on the row.
   */
  menu?: MenuAction[];
  /** A single action under a long press (no menu), offered to VoiceOver as a custom action. */
  onLongPress?: { label: string; run: () => void };
  /** Shown but not usable for now (a save is running): dimmed and inert. */
  disabled?: boolean;
  /** A row that opens in place: whether it is open, for VoiceOver. Its chevron goes in `trailing`. */
  expanded?: boolean;
  /** More VoiceOver actions (Move up, Move down) for what a gesture does by sight. */
  actions?: { label: string; run: () => void }[];
  accessibilityLabel?: string;
};

/**
 * A list row that highlights under the finger, like an iOS table cell. At
 * the accessibility text sizes its words wrap and the value moves under the
 * title, as in iOS's own lists, instead of being cut short.
 */
export function Row({ title, detail: given, detailMark, value, leading, trailing, chevron, quiet, destructive, form, onPress, menu, onLongPress, disabled, expanded, actions: extra = [], accessibilityLabel }: RowProps) {
  const c = useBlanc();
  const large = useLargeText();
  const detail = detailLine(given);
  // At the accessibility sizes each part of the line ("6:58 AM · 16 min ·
  // 0.40 mi") takes its own line, so no figure breaks from its unit ("16 /
  // min"); a long wrapped line here was also drawn on one clipped line.
  // VoiceOver still reads the line whole.
  const shownDetail = large && detail ? detail.split(' · ').join('\n') : detail;
  // In parts on one line, the first gives way; at the large sizes the line wraps whole.
  const parts = typeof given !== 'string' && given && given.length > 1 && given[0] && !large ? given : null;
  // VoiceOver offers the menu's items (or the long-press action) and any
  // swipe actions around the row. A swipe action the menu covers (Delete in
  // both, Remove where the menu says from what, or More, which opens the same
  // items) is left out.
  const held = menu && menu.length > 0 ? menuAccessibility(menu) : null;
  const heldLabels = held ? ['More', ...held.actions.map((action) => action.label)] : [];
  const swipe = (useSwipeActions() ?? []).filter((action) => !heldLabels.some((label) => label === action.label || label.startsWith(`${action.label} `)));
  const actions = [
    ...(held ? held.actions : onLongPress ? [{ name: 'longpress', label: onLongPress.label }] : []),
    ...swipe.map((action) => ({ name: `swipe:${action.label}`, label: action.label })),
    ...extra.map((action) => ({ name: `extra:${action.label}`, label: action.label })),
  ];
  const onAction = (name: string) => {
    if (held?.run(name)) return;
    if (name === 'longpress') onLongPress?.run();
    else if (name.startsWith('extra:')) extra.find((action) => `extra:${action.label}` === name)?.run();
    else swipe.find((action) => `swipe:${action.label}` === name)?.onPress();
  };
  // With iOS's context menu the hold is the menu's own; an older build
  // shows the same actions as a sheet.
  const longPress = held
    ? hasHoldMenu
      ? undefined
      : () => showActionSheet(title, menu ?? [])
    : onLongPress?.run;
  // When the row itself is the accessible container, its label speaks every line
  // once so inner BlancText nodes skip redundant shorthand work; a non-pressable
  // row with a trailing control leaves VoiceOver to visit each child text.
  const parentSpeaks = Boolean(onPress || longPress || held || !trailing);
  // Spoken as its words only: icons such as the chevron add nothing, and
  // shorthand reads as words ("3 × 8–12 · last 135 lb" as "3 × 8 to 12,
  // last 135 pounds").
  const label = parentSpeaks ? speak(accessibilityLabel ?? [title, detail, value].filter(Boolean).join(', ')) : undefined;
  const content = (
    <>
      {leading}
      <View style={{ flex: 1, minWidth: 0 }}>
        {/* One-line rows read in regular weight, as iOS's lists do; a row with a detail line leads with a medium title. */}
        <BlancText variant={quiet || form || !detail ? 'body' : 'bodyStrong'} tone={destructive ? 'live' : quiet ? 'graphite' : 'ink'} numberOfLines={large ? undefined : 1} spoken={!parentSpeaks}>
          {title}
        </BlancText>
        {detail && detailMark ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 1 }}>
            {detailMark}
            {parts ? (
              <PartsLine parts={parts} spoken={!parentSpeaks} style={{ flex: 1 }} />
            ) : (
              <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 1} spoken={!parentSpeaks} style={{ flexShrink: 1 }}>
                {shownDetail}
              </BlancText>
            )}
          </View>
        ) : parts ? (
          <PartsLine parts={parts} spoken={!parentSpeaks} style={{ marginTop: 1 }} />
        ) : detail ? (
          <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 1} spoken={!parentSpeaks} style={{ marginTop: 1 }}>
            {shownDetail}
          </BlancText>
        ) : null}
        {value && large ? (
          <BlancText variant={form ? 'body' : 'secondary'} tone="graphite" spoken={!parentSpeaks} style={{ marginTop: 1, fontVariant: ['tabular-nums'] }}>
            {value}
          </BlancText>
        ) : null}
      </View>
      {value && !large ? (
        // Beside a two-line row the value sits on the title's line, so a column of values reads down with the names.
        <BlancText
          variant={form ? 'body' : 'secondary'}
          tone="graphite"
          spoken={!parentSpeaks}
          style={[{ fontVariant: ['tabular-nums'] }, detail ? { alignSelf: 'flex-start', marginTop: 2 } : null]}>
          {value}
        </BlancText>
      ) : null}
      {trailing}
      {chevron ? (
        <SymbolView name="chevron.right" size={13} weight="semibold" tintColor={c.upcoming} />
      ) : null}
    </>
  );

  const rowStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    // One line is iOS's 52 pt list row; a row with a detail line keeps 60.
    minHeight: form || !detail ? 52 : 60,
    paddingVertical: 10,
    paddingLeft: 18,
    paddingRight: 16,
  };

  if (!onPress && !longPress && !held) {
    // Read as one element, unless it holds a control (a Start button, say)
    // that VoiceOver must still reach on its own.
    return (
      <View
        style={rowStyle}
        accessible={!trailing}
        accessibilityLabel={trailing ? undefined : label}
        accessibilityActions={!trailing && actions.length > 0 ? actions : undefined}
        onAccessibilityAction={(event) => onAction(event.nativeEvent.actionName)}>
        {content}
      </View>
    );
  }

  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled || expanded !== undefined ? { disabled, expanded } : undefined}
      disabled={disabled}
      accessibilityActions={actions.length > 0 ? actions : undefined}
      onAccessibilityAction={(event) => onAction(event.nativeEvent.actionName)}
      onPress={() => {
        // A tap while another row stands open only closes that row, as in Mail.
        if (closeOpenSwipeRow()) return;
        if (!onPress) return;
        haptics.tap();
        onPress();
      }}
      onLongPress={
        longPress
          ? () => {
              if (closeOpenSwipeRow()) return;
              haptics.select();
              longPress();
            }
          : undefined
      }
      style={({ pressed }) => [rowStyle, { backgroundColor: pressed ? c.pressed : 'transparent', opacity: disabled ? 0.4 : 1 }]}>
      {content}
    </Pressable>
  );
  return held && hasHoldMenu ? (
    <HoldMenu actions={menu ?? []} enabled={!disabled}>
      {row}
    </HoldMenu>
  ) : (
    row
  );
}

/**
 * A detail in parts on one line: the first part (an amount) is cut short with
 * an ellipsis while the rest stays whole beside it; only a rest wider than
 * the whole line is cut, at its end. The row's label speaks the full line.
 */
function PartsLine({ parts: [shrinks, ...whole], spoken, style }: { parts: DetailParts; spoken: boolean; style?: ViewStyle }) {
  const rest = whole.filter(Boolean).join(' · ');
  return (
    <View style={[{ flexDirection: 'row', minWidth: 0 }, style]}>
      <BlancText variant="secondary" tone="graphite" numberOfLines={1} spoken={spoken} style={{ flexShrink: 1 }}>
        {shrinks}
      </BlancText>
      {rest ? (
        <BlancText variant="secondary" tone="graphite" numberOfLines={1} spoken={spoken} style={{ flexShrink: 0, maxWidth: '100%' }}>
          {` · ${rest}`}
        </BlancText>
      ) : null}
    </View>
  );
}

/** Where a rule stops short of a Label's right edge: the screen's right gutter. */
export const HAIRLINE_END = 16;

/**
 * A 1-pixel rule between rows, inset to line up with row text. With no card
 * around the rows it ends on the right gutter too, so a list's rules run
 * gutter to gutter under the large title.
 */
export function Hairline({ inset = 18, end = HAIRLINE_END }: { inset?: number; end?: number }) {
  const c = useBlanc();
  return <View style={{ height: StyleSheet.hairlineWidth, marginLeft: inset, marginRight: end, backgroundColor: c.hairline }} />;
}

