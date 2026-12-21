import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { BlancText } from '~/components/BlancText';
import { pageInset, Rule } from '~/components/DailyPage';
import { SheetHeader } from '~/components/SheetHeader';
import { currentChoices, resolveChoices } from '~/lib/choices';
import { haptics } from '~/lib/haptics';

export default function ChoicesPage() {
  const [page] = useState(currentChoices);
  const selected = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!page) return;
    return () => resolveChoices(page, selected.current);
  }, [page]);
  if (!page) return <Redirect href="/" />;
  const { options, title, message, cancelButtonIndex, destructiveButtonIndex, disabledButtonIndices } = page.config;
  const danger = Array.isArray(destructiveButtonIndex) ? destructiveButtonIndex : [destructiveButtonIndex];
  const choose = (index: number) => {
    if (selected.current !== undefined) return;
    selected.current = index;
    haptics.select();
    router.back();
  };
  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 48 }}>
      <SheetHeader title="Choose" />
      <View style={[pageInset, { paddingTop: 26 }]}>
        {title ? <BlancText accessibilityRole="header" variant="section" style={{ marginBottom: 14 }}>{title}</BlancText> : null}
        {message ? <BlancText variant="secondary" tone="graphite" style={{ marginBottom: 20 }}>{message}</BlancText> : null}
        {options.map((label, index) => {
          if (index === cancelButtonIndex) return null;
          const disabled = disabledButtonIndices?.includes(index);
          return (
            <View key={index}>
              <Rule />
              <Pressable
                accessibilityRole="button"
                disabled={disabled}
                accessibilityState={{ disabled }}
                onPress={() => choose(index)}
                style={({ pressed }) => ({ minHeight: 58, justifyContent: 'center', paddingVertical: 10, opacity: pressed || disabled ? 0.5 : 1 })}>
                <BlancText tone={danger.includes(index) ? 'live' : 'ink'}>{label}</BlancText>
              </Pressable>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
