import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { accessibilityLabel, controlSize, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';

import { haptics } from '~/lib/haptics';
import { space } from '~/theme/blanc';

/** What History is laid out by: the days it was done on, or the lifts that were done. */
export type HistoryTab = 'days' | 'lifts';

/** The tab a link asks for. Anything else opens on the days. */
export const historyTab = (asked: string | string[] | undefined): HistoryTab => (asked === 'lifts' ? 'lifts' : 'days');

/** iOS's own segmented control, under History's title. */
export function HistorySwitch({ tab, onTab }: { tab: HistoryTab; onTab: (tab: HistoryTab) => void }) {
  return (
    <Host ignoreSafeArea="all" matchContents={{ vertical: true }} style={{ marginHorizontal: space.inset, marginTop: 10 }}>
      <Picker
        selection={tab}
        onSelectionChange={(next) => {
          if (next === tab) return;
          haptics.select();
          onTab(next as HistoryTab);
        }}
        modifiers={[pickerStyle('segmented'), controlSize('large'), accessibilityLabel('Show history by')]}>
        <SwiftText modifiers={[tag('days')]}>Days</SwiftText>
        <SwiftText modifiers={[tag('lifts')]}>Lifts</SwiftText>
      </Picker>
    </Host>
  );
}
