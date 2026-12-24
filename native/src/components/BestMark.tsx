import { View } from 'react-native';

import { copper, useBlancTheme } from '~/theme/blanc';

/**
 * The all-time best, wherever its figures are written: a dot of the copper the
 * glass runs into a lift's peak. It is never the only thing that says so to
 * VoiceOver, which hears it in the words beside it.
 */
export function BestMark() {
  const { dark, contrast } = useBlancTheme();
  const size = contrast ? 8 : 6;
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: copper[contrast ? (dark ? 'darkContrast' : 'lightContrast') : dark ? 'dark' : 'light'] }} />;
}
