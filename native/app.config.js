// Two builds of the one app (app.json is the base):
// - the test app, by default: "hyPer Native", app.hyper.native, scheme
//   hyper-native, installed beside the released hyPer app;
// - the released app, with HYPER_APP=release: it keeps the Capacitor app's
//   identity (bundle ID app.hyper.mobile, scheme app.hyper.mobile, the
//   widget extension's app.hyper.mobile.HyperWidgets), so the 2.0 update
//   replaced that app on TestFlight and on the phone and kept its sign-in,
//   Health permission and the WHOOP and sign-in return addresses.
// Both builds take app.json's version (2.1.0). A ship sets the next ones
// (native/fastlane): HYPER_APP_VERSION the version people see, raised on every
// upload (2.0.1, 2.0.2...), and HYPER_BUILD_NUMBER the build number (TestFlight
// needs a new one each upload).
// Crash reporting (Sentry). The app reports only with EXPO_PUBLIC_SENTRY_DSN
// set (native/src/lib/crashReporting.ts). A Release build uploads source maps and
// debug symbols only with SENTRY_AUTH_TOKEN (and SENTRY_ORG, SENTRY_PROJECT)
// set; without them it builds as before. scripts/ship.sh reads all four from .env.
function sentryPlugin() {
  const options = { disableAutoUpload: !process.env.SENTRY_AUTH_TOKEN };
  if (process.env.SENTRY_ORG) options.organization = process.env.SENTRY_ORG;
  if (process.env.SENTRY_PROJECT) options.project = process.env.SENTRY_PROJECT;
  return ['@sentry/react-native/expo', options];
}

module.exports = ({ config }) => {
  const version = process.env.HYPER_APP_VERSION;
  if (version && !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('HYPER_APP_VERSION must be three whole numbers, like 2.0.1.');
  }
  const buildNumber = process.env.HYPER_BUILD_NUMBER;
  if (buildNumber && !/^\d+$/.test(buildNumber)) throw new Error('HYPER_BUILD_NUMBER must be a whole number.');
  const base = {
    ...config,
    ...(version ? { version } : {}),
    ios: { ...config.ios, ...(buildNumber ? { buildNumber } : {}) },
    plugins: [...(config.plugins ?? []), sentryPlugin()],
  };
  if (process.env.HYPER_APP !== 'release') return base;
  // GPS runs stay behind early_access for the initial App Store release, so
  // release builds omit the run-only background modes (Apple Guideline 2.5.4).
  // The separate hyPer Native test build keeps them for lock-screen run tests.
  const releaseInfoPlist = { ...base.ios.infoPlist, CFBundleDisplayName: 'hyPer' };
  const backgroundModes = (releaseInfoPlist.UIBackgroundModes ?? []).filter((mode) => mode !== 'location' && mode !== 'audio');
  if (backgroundModes.length > 0) releaseInfoPlist.UIBackgroundModes = backgroundModes;
  else delete releaseInfoPlist.UIBackgroundModes;
  return {
    ...base,
    scheme: 'app.hyper.mobile',
    ios: {
      ...base.ios,
      bundleIdentifier: 'app.hyper.mobile',
      infoPlist: releaseInfoPlist,
    },
    extra: { ...base.extra, widgetBundleIdentifier: 'app.hyper.mobile.HyperWidgets' },
  };
};
