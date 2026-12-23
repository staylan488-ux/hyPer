import Svg, { Circle, Path } from 'react-native-svg';

import { useBlanc } from '~/theme/blanc';

/** From the first line of a movement's name (`from`, `y`) to its layers in the block (`to`, `end`). */
export function LeaderLine({ from, to, y, end, strong }: { from: number; to: number; y: number; end: number; strong: boolean }) {
  const c = useBlanc();
  if (to - from <= 4) return null;
  // Only as big as the line itself, with room for its round end.
  const left = Math.min(from, to) - 2, top = Math.min(y, end) - 2, foot = end - top, start = y - top;
  const a = from - left, b = to - left, turn = Math.max(a, b - 26), bend = (b - turn) * 0.46;
  const color = strong ? c.graphite : c.mark;
  return (
    <Svg pointerEvents="none" style={{ position: 'absolute', left, top, width: b + 3, height: Math.abs(end - y) + 4 }}>
      <Path d={`M${a} ${start}H${turn}C${turn + bend} ${start} ${b - bend} ${foot} ${b} ${foot}`} stroke={color} strokeWidth={0.75} fill="none" />
      <Circle cx={b} cy={foot} r={1.75} fill={color} />
    </Svg>
  );
}
