import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';

/**
 * hyPer's public pages (site/ in the repo, served from thehyper.app). Keep
 * App Store Connect's policy and support URLs pointing at these addresses too.
 */
const SITE = 'https://thehyper.app';
export const PRIVACY_URL = `${SITE}/privacy/`;
export const TERMS_URL = `${SITE}/terms/`;
export const SUPPORT_URL = `${SITE}/support/`;

/**
 * The App Store's Apple ID for hyPer (App Store Connect › App Information).
 * Used by the Update hyPer screen to open the App Store listing directly.
 */
export const APP_STORE_ID: string | null = '6792985997';

export function appStoreUrl(): string {
  return APP_STORE_ID
    ? `itms-apps://apps.apple.com/app/id${APP_STORE_ID}`
    : 'itms-apps://search.itunes.apple.com/WebObjects/MZSearch.woa/wa/search?media=software&term=hyPer';
}

/** A page of ours, in Safari's sheet over the app, so closing it comes straight back. */
export async function openPage(url: string): Promise<void> {
  try {
    await WebBrowser.openBrowserAsync(url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET });
  } catch {
    await Linking.openURL(url).catch(() => {});
  }
}
