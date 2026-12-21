import { useGenericKeyboardHandler, type NativeEvent } from 'react-native-keyboard-controller';
import { useSharedValue } from 'react-native-reanimated';

/**
 * On iOS the controller's default shared values take the destination as
 * soon as the keyboard starts moving. Follow the measured frames instead,
 * including a drag that reverses direction. A single final event also
 * covers an instant keyboard change.
 */
export function useKeyboardFrame() {
  const height = useSharedValue(0);
  const progress = useSharedValue(0);
  const sync = (event: NativeEvent) => {
    'worklet';
    height.set(Math.max(0, event.height));
    progress.set(Math.min(1, Math.max(0, event.progress || 0)));
  };
  useGenericKeyboardHandler({ onMove: sync, onInteractive: sync, onEnd: sync }, [height, progress]);
  return { height, progress };
}
