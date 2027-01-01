// Metro setup for the native app.
//
// The app imports the shared, tested logic in ../src (stores, data access,
// nutrition and training rules) without copying it:
// - `@/…` resolves to ../src; `~/…` is this app's src.
// - Packages imported from ../src resolve from this app's node_modules, so there
//   is one React, one Zustand and one Supabase client.
// - A few shared modules that need the phone (haptics, notifications, the
//   Keychain session and so on) are swapped for native versions from
//   src/platform, whether they are imported by alias or relative path. The
//   shared file must still exist: the swap matches the path it resolves to.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const { createDevScreen } = require('./scripts/dev-screen.cjs');

const projectRoot = __dirname;
const sharedSrc = path.resolve(projectRoot, '..', 'src');
const platformDir = path.join(projectRoot, 'src', 'platform');

/** Shared module (path inside ../src, without extension) -> native replacement. */
const replacements = {
  'lib/mealKeychain': 'mealKeychain.ts',
  'lib/supabase': 'supabase.ts',
  'lib/nativeBridge': 'nativeBridge.ts',
  'lib/nativeAuth': 'nativeAuth.ts',
  'preview/flag': 'previewFlag.ts',
  'lib/appVisibility': 'appVisibility.ts',
  'lib/keepAwake': 'keepAwake.ts',
  'lib/restNotifications': 'restNotifications.ts',
  'lib/liveActivity': 'liveActivity.ts',
  'lib/commitFocusedField': 'commitFocusedField.ts',
  'lib/runTrackerCues': 'runTrackerCues.ts',
};
const replacementByFile = new Map();
for (const [shared, native] of Object.entries(replacements)) {
  for (const ext of ['.ts', '.tsx']) {
    replacementByFile.set(path.join(sharedSrc, shared + ext), path.join(platformDir, native));
  }
}

const config = getDefaultConfig(projectRoot);
// The Gemini food analyzer's shapes and serving rules live with its edge
// function and are shared with this app through src/lib/foodTrial.
const foodTrialShared = path.resolve(projectRoot, '..', 'supabase', 'functions', 'analyze-food-trial');
// Shared meal versions, workout notes and set ranges run on the phone too.
const functionShared = path.resolve(projectRoot, '..', 'supabase', 'functions', '_shared');
// USDA's calorie rules, shared with the food lookup function.
const foodLookupShared = path.resolve(projectRoot, '..', 'supabase', 'functions', 'food-lookup');
// Every folder outside this one that the app imports from, or a build cannot find its files.
config.watchFolders = [...(config.watchFolders ?? []), sharedSrc, foodTrialShared, functionShared, foodLookupShared];

// `curl 'localhost:8081/hyper/go?route=/train'` opens a screen in a running
// Debug app and answers when it is still (scripts/dev-screen.cjs).
const devScreen = createDevScreen();
const upstreamMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (metroMiddleware, server) => {
  const following = upstreamMiddleware ? upstreamMiddleware(metroMiddleware, server) : metroMiddleware;
  return (req, res, next) => devScreen(req, res, () => following(req, res, next));
};

const upstreamResolve = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstreamResolve ?? context.resolveRequest;
  let request = moduleName;
  let requestContext = context;

  if (moduleName.startsWith('@/')) {
    request = path.join(sharedSrc, moduleName.slice(2));
  } else if (moduleName.startsWith('~/')) {
    request = path.join(projectRoot, 'src', moduleName.slice(2));
  } else if (
    (context.originModulePath.startsWith(sharedSrc + path.sep) || context.originModulePath.startsWith(foodTrialShared + path.sep)) &&
    !moduleName.startsWith('.') &&
    !path.isAbsolute(moduleName)
  ) {
    // A package imported by shared code: resolve it as if this app imported it.
    requestContext = { ...context, originModulePath: path.join(projectRoot, 'package.json') };
  }

  const result = resolve(requestContext, request, platform);
  if (result && result.type === 'sourceFile') {
    const replacement = replacementByFile.get(result.filePath);
    if (replacement) return { type: 'sourceFile', filePath: replacement };
  }
  return result;
};

module.exports = config;
