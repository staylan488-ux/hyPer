import { hyperKeychain } from '../../modules/hyper-keychain';
import { isPreviewActive } from './previewFlag';

// Keep sample meals in memory. Real retries use a distinct account-scoped
// key, independent of the signed-in session.
export const mealKeychain = isPreviewActive() ? null : hyperKeychain;
