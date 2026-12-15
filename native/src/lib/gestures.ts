import { Gesture } from 'react-native-gesture-handler';

// On iOS the hold fails above 10 pt, but the default pan can win at exactly
// 10 pt. Leave room for an ordinary swipe to scroll before the timer fires.
export const HOLD_PAN_DISTANCE = 12;

/** Tap to pin a reading, or hold and slide for a temporary reading. */
export function chartGesture(select: (x: number) => void, tap: (x: number) => void, clear: () => void) {
  return Gesture.Exclusive(
    Gesture.Pan()
      .minDistance(HOLD_PAN_DISTANCE)
      .activateAfterLongPress(160)
      .runOnJS(true)
      .onStart((event) => select(event.x))
      .onUpdate((event) => select(event.x))
      // Finalize also runs for a failed hold, clearing the tap's new selection.
      .onEnd(clear),
    Gesture.Tap()
      .runOnJS(true)
      .onEnd((event) => tap(event.x)),
  );
}
