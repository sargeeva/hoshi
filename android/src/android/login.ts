import { App } from '@capacitor/app';
import Store from 'electron-store';

import { getAccessToken } from '../modules/anilist/anilistApi';
import { getClientData, hasClientData } from '../modules/anilistClient';
import { HoshiProxy } from './net';

/**
 * AniList sign-in on Android (the desktop main process does this there).
 * The browser comes back to hoshi://index?code=... (an intent filter in
 * AndroidManifest.xml), and the code is traded for a token here. Pasting
 * the code into the sign-in box works too ('handle-login').
 */

const STORE = new Store();

export const authUrl = () => {
  const { clientId, redirectUri } = getClientData();
  return `https://anilist.co/api/v2/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code`;
};

export const openLogin = () => {
  if (!hasClientData()) {
    window.alert(
      'Enter your AniList API client ID and secret in Settings > Account & Sync > AniList API client first (or sync them from your PC).',
    );
    return;
  }
  const { redirectUri } = getClientData();
  // http://127.0.0.1:<port>/... : the browser comes back to a listener in
  // the app (LoginListener.java), which works with any browser
  const local = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)(\/[^?#]*)?/i.exec(redirectUri);
  if (local) {
    HoshiProxy.waitForLogin({ port: Number(local[2]), path: local[3] || '/' })
      .then(({ code }) => finishLogin(code))
      .catch((error) => window.alert(`AniList sign-in: ${error?.message ?? error}`));
  }
  window.open(authUrl(), '_system');
};

export const finishLogin = async (code: string) => {
  try {
    const token = await getAccessToken(decodeURIComponent(code.trim()));
    if (!token) throw new Error('AniList sent no token.');
    STORE.set('access_token', token);
    STORE.set('logged', true);
    window.location.reload();
  } catch (error: any) {
    window.alert(`AniList sign-in failed: ${error?.message ?? error}`);
  }
};

export const logout = () => {
  STORE.set('logged', false);
  STORE.delete('access_token');
  window.location.reload();
};

/** catches hoshi://index?code=... when the browser hands back */
export const installLoginReturn = () => {
  App.addListener('appUrlOpen', ({ url }) => {
    const code = /[?&]code=([^&#]+)/.exec(url ?? '')?.[1];
    if (/^(hoshi|akuse):\/\//i.test(url ?? '') && code) finishLogin(code);
  }).catch(() => {});
};
