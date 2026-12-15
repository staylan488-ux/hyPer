import { useLocalSearchParams } from 'expo-router';

import { TargetsEditor } from '~/components/TargetsEditor';

export default function TargetsEditSheet() {
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  return <TargetsEditor focus={focus} />;
}
