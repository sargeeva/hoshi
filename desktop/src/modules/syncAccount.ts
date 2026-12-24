/**
 * The AniList sign-in part of phone sync, kept free of other imports so the
 * desktop main process (main/syncServer.ts) can use it. See sync.ts.
 */

export interface SyncedSettings {
  values: Record<string, unknown>;
  /** when each setting last changed on the device that has this copy */
  stamps: Record<string, number>;
}

interface AccountCarrier {
  settings?: SyncedSettings;
  sealed?: { iv: string; data: string };
}

/** the AniList sign-in and API client */
export const ACCOUNT_SETTINGS = [
  'anilist_client_id',
  'anilist_client_secret',
  'anilist_redirect_uri',
  'access_token',
  'logged',
];

/** takes the account settings out of a payload (to be encrypted for the trip) */
export const splitAccount = (payload: AccountCarrier): SyncedSettings | null => {
  if (!payload.settings) return null;
  const part: SyncedSettings = { values: {}, stamps: {} };
  ACCOUNT_SETTINGS.forEach((key) => {
    if (key in payload.settings!.values) part.values[key] = payload.settings!.values[key];
    if (key in payload.settings!.stamps) part.stamps[key] = payload.settings!.stamps[key];
    delete payload.settings!.values[key];
    delete payload.settings!.stamps[key];
  });
  return part;
};

/** puts decrypted account settings back into a payload */
export const joinAccount = (payload: AccountCarrier, part: SyncedSettings) => {
  payload.settings ??= { values: {}, stamps: {} };
  Object.assign(payload.settings.values, part.values ?? {});
  Object.assign(payload.settings.stamps, part.stamps ?? {});
  delete payload.sealed;
};

/** key material both sides share: the pairing token */
export const accountKeyText = (token: string) => `hoshi-sync-account:${token}`;
