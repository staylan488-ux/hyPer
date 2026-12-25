import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, View } from 'react-native';

import { lookupBarcode } from '@/lib/barcodeLookup';
import {
  BARCODE_AVAILABILITY_TIMEOUT_MS,
  BARCODE_LOOKUP_TIMEOUT_MS,
  BARCODE_MESSAGES,
  BARCODE_SCAN_TIMEOUT_MS,
  normalizeBarcode,
  normalizeFoodBarcode,
} from '@/lib/barcodes';
import { createRequestGate } from '@/lib/requestGate';
import { withTimeout } from '@/lib/withTimeout';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldRow } from '~/components/Form';
import { Label } from '~/components/Label';
import { announce, useAnnounce } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { space } from '~/theme/blanc';

import { HyperBarcode } from '../../modules/hyper-barcode';
import { useLoggerActions, useLoggerState } from './context';

type ScanState = 'starting' | 'idle' | 'looking-up' | 'error';

async function resolveBarcodeSafely(barcode: string, isCurrent: () => boolean) {
  try {
    return { ok: true as const, result: await withTimeout(lookupBarcode(barcode, isCurrent), BARCODE_LOOKUP_TIMEOUT_MS, BARCODE_MESSAGES.timeout) };
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : BARCODE_MESSAGES.failed };
  }
}

async function scanWithCameraSafely() {
  try {
    const { available } = await withTimeout(
      HyperBarcode.getAvailability(),
      BARCODE_AVAILABILITY_TIMEOUT_MS,
      'The camera did not respond.',
    );
    if (!available) return { status: 'unavailable' as const };
    const scanned = await withTimeout(HyperBarcode.scanBarcode(), BARCODE_SCAN_TIMEOUT_MS, 'The scan timed out.');
    return { status: 'scanned' as const, rawValue: scanned.rawValue, format: scanned.format };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'CANCELLED') return { status: 'cancelled' as const };
    return {
      status: 'error' as const,
      cameraBlocked: code === 'SCAN_FAILED',
      message:
        code === 'SCAN_FAILED'
          ? 'The camera stopped. If camera access is off, allow it for hyPer in Settings, then scan again.'
          : error instanceof Error
            ? error.message
            : 'Could not start the scanner.',
    };
  }
}

/**
 * Scan: Scan barcode opens VisionKit's scanner (the camera never opens just
 * because the tab did; the owner asked for that on 2026-10-27); digits can be
 * typed instead. A miss offers to create the product.
 */
export function ScanTab({ onCreateProduct, takeScanRequest }: {
  /** Only a press on the search bar scanner can request a scan on entry. */
  takeScanRequest?: () => boolean;
  onCreateProduct: (barcode: string | null) => void }) {
  const { beginBusy, chooseFood } = useLoggerActions();
  const { purpose } = useLoggerState();
  const [state, setState] = useState<ScanState>('idle');
  const [message, setMessage] = useState('Scan a barcode or enter its digits.');
  const [available, setAvailable] = useState(true);
  const [digits, setDigits] = useState('');
  const [missed, setMissed] = useState<string | null>(null);
  // A barcode whose lookup got no answer, for Retry.
  const [failed, setFailed] = useState<string | null>(null);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  // a newer scan, or leaving Scan, drops a late result
  const [gate] = useState(createRequestGate);
  useEffect(() => () => gate.invalidate(), [gate]);
  // Leaving Scan discards its result, so it releases the sheet immediately.
  useEffect(() => {
    if (state !== 'looking-up') return;
    return beginBusy();
  }, [state, beginBusy]);

  const resolve = useCallback(
    // pressed: Look up barcode, whose capsule has already given its tap.
    async (rawValue: string, format?: string, pressed = false) => {
      const barcode = normalizeFoodBarcode(rawValue, format);
      if (!barcode) {
        haptics.error();
        setState('error');
        setMessage(BARCODE_MESSAGES.invalid);
        return;
      }
      if (!pressed) haptics.tap();
      setMissed(null);
      setFailed(null);
      setCameraBlocked(false);
      setState('looking-up');
      setMessage(`Looking up ${barcode}…`);
      const isCurrent = gate.begin();
      const outcome = await resolveBarcodeSafely(barcode, isCurrent);
      if (!isCurrent()) return;
      if (!outcome.ok) {
        haptics.error();
        setFailed(barcode);
        setState('error');
        setMessage(outcome.message);
        return;
      }
      const { result } = outcome;
      if (result.status === 'stale') return;
      if (result.status === 'failed') {
        haptics.error();
        setFailed(barcode);
        setState('error');
        setMessage(BARCODE_MESSAGES[result.reason]);
        return;
      }
      if (result.status === 'miss') {
        haptics.error();
        setMissed(barcode);
        setState('error');
        setMessage(BARCODE_MESSAGES.miss);
        return;
      }
      setState('idle');
      setMessage(BARCODE_MESSAGES.found);
      // The review takes this tab's place, so its line is never read.
      announce(`Found ${result.food.name}`);
      chooseFood(result.food, { source: 'barcode', barcode, provider: result.provider });
    },
    [chooseFood, gate],
  );

  const scan = useCallback(async () => {
    setFailed(null);
    setCameraBlocked(false);
    setState('starting');
    setMessage('Opening the camera…');
    const outcome = await scanWithCameraSafely();
    if (outcome.status === 'unavailable') {
      setAvailable(false);
      setState('idle');
      setMessage('Barcode scanning is not available on this device. Enter the digits below.');
      return;
    }
    if (outcome.status === 'cancelled') {
      setState('idle');
      setMessage('Scan a barcode or enter its digits.');
      return;
    }
    if (outcome.status === 'error') {
      haptics.error();
      setCameraBlocked(outcome.cameraBlocked);
      setState('error');
      setMessage(outcome.message);
      return;
    }
    await resolve(outcome.rawValue, outcome.format);
  }, [resolve]);

  useEffect(() => {
    // A direct scan checks availability itself. For other routes, check
    // without opening the camera so we can still offer manual digits.
    if (takeScanRequest?.()) {
      void scan();
      return;
    }
    let current = true;
    void withTimeout(HyperBarcode.getAvailability(), BARCODE_AVAILABILITY_TIMEOUT_MS, 'The camera did not respond.')
      .then(({ available: ok }) => {
        if (!current || ok) return;
        setAvailable(false);
        setMessage('Barcode scanning is not available on this device. Enter the digits below.');
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [scan, takeScanRequest]);

  const typed = normalizeBarcode(digits);
  const typedValid = Boolean(normalizeFoodBarcode(typed));
  const busy = state === 'starting' || state === 'looking-up';
  // The status line as it changes: a lookup, a miss, an error, no scanner.
  // Not the opening prompt, nor "Opening the camera" (the scanner says so itself).
  useAnnounce(state === 'looking-up' ? 'Looking up the barcode' : state === 'error' || !available ? message : null);

  return (
    <View style={{ marginTop: 18 }}>
      <View style={{ paddingHorizontal: space.gutter, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 24 }}>
        {busy ? <ActivityIndicator size="small" /> : null}
        <BlancText variant="secondary" tone={state === 'error' ? 'live' : 'graphite'} style={{ flex: 1 }}>
          {message}
        </BlancText>
      </View>

      {cameraBlocked ? (
        <View style={{ paddingHorizontal: space.inset, marginTop: 12 }}>
          <Capsule title="Open Settings" variant="quiet" onPress={() => void Linking.openSettings()} />
        </View>
      ) : null}

      {failed ? (
        <View style={{ paddingHorizontal: space.inset, marginTop: 12 }}>
          <Capsule title="Retry" variant="quiet" onPress={() => void resolve(failed, undefined, true)} />
        </View>
      ) : null}

      {available ? (
        <View style={{ paddingHorizontal: space.inset, marginTop: 16 }}>
          <Capsule
            title={state === 'idle' && message === BARCODE_MESSAGES.found ? 'Scan again' : 'Scan barcode'}
            size="large"
            fill
            onPress={() => void scan()}
            disabled={busy}
          />
        </View>
      ) : null}

      {missed ? (
        <View style={{ paddingHorizontal: space.gutter, marginTop: 18, gap: 12 }}>
          <BlancText variant="secondary">
            {purpose === 'ingredients'
              ? `No catalog match for barcode ${missed}. Enter the package nutrition to add this ingredient.`
              : `No catalog match for barcode ${missed}. Enter it from the package label once and it will be yours on every future scan.`}
          </BlancText>
          <Capsule
            title={purpose === 'ingredients' ? 'Enter ingredient manually' : 'Create a saved product'}
            variant="quiet"
            onPress={() => onCreateProduct(purpose === 'ingredients' ? null : missed)}
          />
        </View>
      ) : null}

      <View style={{ marginTop: 26 }}>
        <Label>
          <FieldRow
            label="Barcode"
            value={digits}
            onChangeText={(text) => setDigits(text.replace(/\D/g, '').slice(0, 14))}
            keyboardType="number-pad"
            placeholder="Digits"
            // The number pad's bar then carries Search, which looks the digits up.
            returnKeyType="search"
            onSubmitEditing={() => {
              if (typed && !busy) void resolve(typed);
            }}
          />
        </Label>
        {/* Scan's size; the main action when this phone cannot scan. */}
        <View style={{ paddingHorizontal: space.inset, marginTop: 12 }}>
          <Capsule title="Look up barcode" variant={available ? 'quiet' : 'primary'} size="large" fill disabled={!typedValid || busy} onPress={() => void resolve(typed, undefined, true)} />
        </View>
      </View>

      <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 24 }}>
        Product fallback data from{' '}
        <BlancText
          variant="footnote"
          accessibilityRole="link"
          style={{ textDecorationLine: 'underline' }}
          onPress={() => void Linking.openURL('https://world.openfoodfacts.org/')}>
          Open Food Facts
        </BlancText>{' '}
        under the{' '}
        <BlancText
          variant="footnote"
          accessibilityRole="link"
          style={{ textDecorationLine: 'underline' }}
          onPress={() => void Linking.openURL('https://world.openfoodfacts.org/terms-of-use')}>
          ODbL
        </BlancText>
        . Branded food data{' '}
        <BlancText
          variant="footnote"
          accessibilityRole="link"
          style={{ textDecorationLine: 'underline' }}
          onPress={() => void Linking.openURL('https://www.fatsecret.com')}>
          Powered by fatsecret
        </BlancText>
        .
      </BlancText>
    </View>
  );
}
