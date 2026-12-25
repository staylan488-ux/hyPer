// Phones get locked right after Log set. Suspended then, the app would neither
// finish a slow save nor start the rest and its alert, so each save holds iOS
// background time of its own (about 30 s, longer than a save can take) until
// it lands or fails. iOS ends one that runs out, and ending it again is safe.
import { keepRunningWhileSetsSave } from '@/lib/workoutFinish';

import { beginBackgroundTask, endBackgroundTask } from '../../modules/hyper-activity';

/** The rest that follows a save, and its "Rest over" alert, are set up first. */
const REST_SETUP_MS = 2_000;

keepRunningWhileSetsSave(() => {
  const token = beginBackgroundTask('SetSave');
  return () => {
    setTimeout(() => endBackgroundTask(token), REST_SETUP_MS);
  };
});
