import { SymbolView } from 'expo-symbols';
import { Pressable, View } from 'react-native';

import { useBlanc } from '~/theme/blanc';

export function PortionButton({ symbol, label, disabled, onPress }: {
  symbol: 'minus' | 'plus' | 'xmark';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const c = useBlanc();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ width: 44, height: 44, justifyContent: 'center', alignItems: 'center', opacity: disabled ? 0.35 : pressed ? 0.55 : 1 })}>
      <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: symbol === 'xmark' ? 'transparent' : c.fill }}>
        <SymbolView name={symbol} size={14} weight="medium" tintColor={symbol === 'xmark' ? c.graphite : c.ink} />
      </View>
    </Pressable>
  );
}
