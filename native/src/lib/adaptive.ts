import { runningBundleIdentifier } from '../../modules/hyper-keychain/bundle';

// Both iPhone builds use Adaptive by default. Set the flag to 0 at build
// time to compare the previous layout without changing app identity.
const bundle = runningBundleIdentifier();
export const adaptive = (bundle === 'app.hyper.mobile' || bundle === 'app.hyper.native')
  && process.env.EXPO_PUBLIC_HYPER_ADAPTIVE !== '0';
