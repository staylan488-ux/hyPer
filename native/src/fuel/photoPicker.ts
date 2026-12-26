import { presentChoices } from '~/lib/choices';
// Shared photo capture, picker coordination and JPEG preparation for both the
// default Gemini meal tab (AiTab) and the early-access worker tab (PhotoTab).
// Lives apart from PhotoTab.tsx so default Gemini users never load the worker UI.
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { type ActionSheetIOSOptions } from 'react-native';

import {
  MAX_ANALYSIS_DATA_URL_CHARS,
  MAX_ANALYSIS_IMAGE_DIMENSION,
  MIN_ANALYSIS_JPEG_QUALITY,
} from '@/lib/photoReview';

import { choosePhotoFromLibrary, openFoodCamera, type PickedPhoto } from './foodCamera';

export { CAMERA_OFF, CAMERA_UNAVAILABLE } from './foodCamera';
export type { PickedPhoto } from './foodCamera';

// One picker at a time: a second (Snap a meal while Add photo's camera is open) would stack on the first.
let pickerUp = false;
// A photo's own menu is up: a camera presented now would sit on it.
let choosingPhoto = false;

/** The camera screen (and the library it opens), the camera prompt or a photo's menu are on screen. */
export const foodPickerUp = () => pickerUp || choosingPhoto;

/** A photo's action sheet (Replace photo, Remove photo); the callback runs for every answer, Cancel included. */
export function showPhotoChoices(options: ActionSheetIOSOptions, onChoice: (index: number) => void): void {
  choosingPhoto = true;
  presentChoices(options, (index) => {
    choosingPhoto = false;
    onChoice(index);
  });
}

/** A tab closed under a photo's menu never hears back from it. */
export const dropPhotoChoices = (): void => {
  choosingPhoto = false;
};

/**
 * A photo from hyPer's camera screen, which opens at once with the photo
 * library a tap away (bottom left), or straight from the library. Null when
 * cancelled or a picker is already up; the camera screen closed while it could
 * not be used (access off, no camera) throws why.
 */
export async function pickFoodPhoto(source: 'camera' | 'library'): Promise<PickedPhoto | null> {
  if (pickerUp) return null;
  pickerUp = true;
  try {
    return await (source === 'camera' ? openFoodCamera() : choosePhotoFromLibrary());
  } finally {
    pickerUp = false;
  }
}

export async function pickCameraPhotoSafely(): Promise<{ photo: PickedPhoto | null; error?: string }> {
  try {
    return { photo: await pickFoodPhoto('camera') };
  } catch (cause) {
    return { photo: null, error: cause instanceof Error ? cause.message : 'Could not open the camera.' };
  }
}

/** Re-encodes a photo as JPEG at most 2576 px on its long edge, within the worker's size budget. */
export async function prepareImage(photo: PickedPhoto): Promise<{ imageBase64: string; mimeType: string }> {
  const scale = Math.min(1, MAX_ANALYSIS_IMAGE_DIMENSION / Math.max(photo.width || 1, photo.height || 1));
  const actions = scale < 1 ? [{ resize: { width: Math.max(1, Math.round(photo.width * scale)) } }] : [];
  let quality = 0.82;
  for (;;) {
    const result = await manipulateAsync(photo.uri, actions, { compress: quality, format: SaveFormat.JPEG, base64: true });
    const base64 = result.base64 ?? '';
    if (!base64) throw new Error('Invalid image format');
    if ('data:image/jpeg;base64,'.length + base64.length <= MAX_ANALYSIS_DATA_URL_CHARS) return { imageBase64: base64, mimeType: 'image/jpeg' };
    if (quality <= MIN_ANALYSIS_JPEG_QUALITY) throw new Error('Image is too large for analysis. Try a closer crop.');
    quality -= 0.08;
  }
}
