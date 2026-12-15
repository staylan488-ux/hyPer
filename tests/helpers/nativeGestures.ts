import { loadNativeModule } from './loadNativeModule';

/** Drive the same gesture builders as the app with the test's handler. */
export function nativeGestures(handler: { Gesture: unknown; GestureDetector: unknown }) {
  const imports = { 'react-native-gesture-handler': handler };
  return { ...imports, '~/lib/gestures': loadNativeModule('lib/gestures.ts', imports) };
}
