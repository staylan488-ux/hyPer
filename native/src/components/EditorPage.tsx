import { createContext, useContext, type ReactNode } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { adaptive } from '~/lib/adaptive';

// Editors share the same full-screen push, safe area and back affordance.
const routes = new Set(['choices', 'log-food', 'close-gap', 'fuel-month', 'movement', 'rest', 'warm-up', 'schedule', 'past-set', 'activity', 'program-exercise', 'program-reorder', 'log-weight', 'targets-edit', 'targets-calculate', 'targets-coach', 'saved-meal', 'swap']);
const InEditor = createContext(false);

export const isEditorPage = (route: string) => adaptive && routes.has(route);
export const useEditorPage = () => useContext(InEditor);

export function EditorPage({ children }: { children: ReactNode }) {
  return (
    <InEditor value>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'left', 'right']}>
        {children}
      </SafeAreaView>
    </InEditor>
  );
}
