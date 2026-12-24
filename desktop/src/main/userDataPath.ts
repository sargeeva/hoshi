import { app } from 'electron';
import path from 'path';

/**
 * Hoshi was renamed from akuse. Keep using the original settings folder
 * (%APPDATA%\akuse-beta) so settings, history, the imported list and custom
 * sources carry over. Must be imported before anything creates a Store.
 */
// HOSHI_PROFILE: a separate settings folder, for trying builds beside the real app
export const testProfile = process.env.HOSHI_PROFILE;
app.setPath('userData', testProfile || path.join(app.getPath('appData'), 'akuse-beta'));
app.setName('Hoshi');
