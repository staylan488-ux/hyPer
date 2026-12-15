import type { ComponentProps, ReactNode } from 'react';
import { View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';

import { space } from '~/theme/blanc';

type LabelProps = ComponentProps<typeof Animated.View>;

const BASE_STYLE: ViewStyle = { marginLeft: space.gutter - space.labelPad, marginRight: 0 };

/**
 * A block of content on the page. Blanc has no cards: what used to be the
 * white label is now only a grouping, with no fill, corners or edge, so its
 * rows and figures sit straight on the ground (and the glass behind it).
 * Hierarchy comes from type, space and hairlines.
 *
 * Its content keeps the label's 18 pt inner edge (`space.labelPad`), so the
 * block reaches 2 pt past the screen's left edge and that inner edge lands on
 * the 16 pt gutter, in line with the large title and the section headers. A
 * row's press highlight runs the screen's full width, as in iOS's own plain
 * lists. When given Reanimated's `layout`, `entering`, or `exiting` props, it
 * uses `Animated.View`; otherwise it renders a plain `View` to avoid per-block
 * Reanimated overhead.
 */
export function Label({ style, children, layout, entering, exiting, animatedProps, ...rest }: LabelProps) {
  if (layout || entering || exiting || animatedProps) {
    return (
      <Animated.View
        {...rest}
        layout={layout}
        entering={entering}
        exiting={exiting}
        animatedProps={animatedProps}
        style={[BASE_STYLE, style]}>
        {children}
      </Animated.View>
    );
  }
  return (
    <View {...(rest as ViewProps)} style={[BASE_STYLE, style as StyleProp<ViewStyle>]}>
      {children as ReactNode}
    </View>
  );
}
