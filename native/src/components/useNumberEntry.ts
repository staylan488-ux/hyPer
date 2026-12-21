import { useRef, useState } from 'react';
import type { TextInputProps } from 'react-native';

import { useScreenReader } from '~/lib/accessibility';
import { adaptive } from '~/lib/adaptive';
import { useBlanc } from '~/theme/blanc';

/**
 * Until the first key, show the original figure in ink as a placeholder.
 * iOS edits an empty buffer, so the first digit replaces the whole figure
 * without a selection. Merely visiting a field must never change the draft.
 * A hardware keyboard, decimal comma and deletion all use the same
 * native onChangeText path. Leave VoiceOver's text editing tools intact.
 */
export function useNumberEntry(input: TextInputProps) {
  const c = useBlanc();
  const reader = useScreenReader();
  const [focused, setFocused] = useState(false);
  const [untouched, setUntouched] = useState(false);
  const pending = useRef(false);
  const { value, keyboardType, onFocus, onBlur, onKeyPress, onChangeText } = input;
  const number = keyboardType === 'decimal-pad' || keyboardType === 'number-pad' || keyboardType === 'numeric';
  if (!adaptive || reader || !number || value === undefined || !onChangeText) return { focused: false, props: {} };

  const props: TextInputProps = {
    caretHidden: true,
    selectionColor: 'transparent',
    selectTextOnFocus: false,
    contextMenuHidden: true,
    autoCorrect: false,
    spellCheck: false,
    ...(untouched && value ? { value: '', placeholder: value, placeholderTextColor: c.ink } : {}),
    onFocus: (event) => {
      pending.current = Boolean(value);
      setFocused(true);
      setUntouched(pending.current);
      onFocus?.(event);
    },
    onKeyPress: (event) => {
      if (pending.current && event.nativeEvent.key === 'Backspace') {
        pending.current = false;
        setUntouched(false);
        onChangeText('');
      }
      onKeyPress?.(event);
    },
    onChangeText: (text) => {
      pending.current = false;
      setUntouched(false);
      onChangeText(text);
    },
    onBlur: (event) => {
      pending.current = false;
      setFocused(false);
      setUntouched(false);
      onBlur?.(event);
    },
  };
  return { focused, props };
}
