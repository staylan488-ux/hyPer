import { createContext, useContext, type ReactNode } from 'react';
import { View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { adaptive } from '~/lib/adaptive';

// Editors share the same full-screen push, safe area and back affordance.
const routes = new Set(['choices', 'log-food', 'close-gap', 'fuel-month', 'movement', 'rest', 'warm-up', 'schedule', 'past-set', 'activity', 'program-exercise', 'program-reorder', 'log-weight', 'targets-edit', 'targets-calculate', 'targets-coach', 'saved-meal', 'swap', 'own-exercise']);
const InEditor = createContext(false);

export const isEditorPage = (route: string) => adaptive && routes.has(route);
export const useEditorPage = () => useContext(InEditor);

/** `over`: shown over a full-screen page, where SafeAreaView finds no edges to keep clear of. */
export function EditorPage({ over, children }: { over?: boolean; children: ReactNode }) {
  const { top } = useSafeAreaInsets();
  return (
    <InEditor value>
      {over ? <View style={{ flex: 1, paddingTop: top }}>{children}</View> : (
        <SafeAreaView style={{ flex: 1 }} edges={['top', 'left', 'right']}>
          {children}
        </SafeAreaView>
      )}
    </InEditor>
  );
}
