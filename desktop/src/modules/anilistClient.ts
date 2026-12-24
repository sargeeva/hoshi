import Store from 'electron-store';

import { ClientData } from '../types/types';

/**
 * AniList API client credentials, entered by the user in
 * Settings > Account & Sync > AniList API client (create a client at
 * https://anilist.co/settings/developer).
 *
 * Read at call time so changes apply without rebuilding the app.
 */

const STORE = new Store();

export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:47822/callback';

export const getClientData = (): ClientData => ({
  clientId: Number(STORE.get('anilist_client_id', 0)) || 0,
  clientSecret: (STORE.get('anilist_client_secret', '') as string) ?? '',
  redirectUri:
    ((STORE.get('anilist_redirect_uri', '') as string) ?? '').trim() ||
    DEFAULT_REDIRECT_URI,
});

export const setClientData = (data: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}) => {
  STORE.set('anilist_client_id', Number(data.clientId.trim()) || 0);
  STORE.set('anilist_client_secret', data.clientSecret.trim());
  STORE.set('anilist_redirect_uri', data.redirectUri.trim());
};

export const hasClientData = () => getClientData().clientId > 0;
