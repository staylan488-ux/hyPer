import type { SecureValueStore } from '@/lib/nativeSecureStorage';

// Outside the iPhone app there is no persistent account storage. Metro
// replaces this module with the iOS implementation.
export const mealKeychain: SecureValueStore | null = null;
