# Hoshi

An anime app for Windows and Android: browse, keep your list, and watch with your own player settings. Your list, history and settings can sync between the PC and the phone.

![Hoshi](docs/screenshot.jpg)

## Download

Get the newest version from [Releases](https://github.com/sargeeva/hoshi/releases/latest):

- **Windows:** `win-hoshi-<version>.exe`. The installer isn't signed, so Windows may ask before running it.
- **Android** (64-bit ARM): `Hoshi-Android.apk`

Hoshi looks for new versions by itself and asks before it installs anything. You can turn that off in Settings > General.

## Sources

Hoshi comes without any sources, and none are provided here. Add a source list in Settings > Sources, from a file or a link (`https://…/list.json` or `gh:user/repo`). A list is a JSON file:

```json
{
  "type": "hoshi-sources",
  "version": 1,
  "name": "My sources",
  "sources": [
    {
      "id": "example",
      "name": "Example",
      "watchUrl": "https://example.org/api/{anilistId}/{episode}/{dub}",
      "headers": { "Referer": "https://example.org/" }
    }
  ]
}
```

Every field is described in [`sourceLists.ts`](desktop/src/modules/providers/sourceLists.ts). Only use sources you're allowed to use.

## Build it yourself

Needs Node.js. The Android app also needs a JDK, the Android SDK and its NDK. Build Android first: the Windows installer includes the APK, so a phone can get it by scanning a code in the app.

```sh
cd android
npm install
npx vite build && npx cap sync android
cd android && ./gradlew assembleDebug

cd ../../desktop
npm install
npm run package:win
```

`desktop/` is the Windows app (Electron), `android/` the phone app (Capacitor). Most of `src/` is the same in both.

## Credits and license

Hoshi is a modified version of [akuse](https://github.com/akuse-app/akuse) by [aleganza](https://github.com/aleganza) and its contributors, changed since 2026. Like akuse it is licensed under the [GNU GPL, version 3 or later](LICENSE).

- Frame generation uses a [RIFE](https://github.com/hzwer/ECCV2022-RIFE) model ([license](desktop/assets/framegen/LICENSE-RIFE.txt))
- The Android torrent engine runs on [nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile), built from [this fork](https://github.com/sargeeva/nodejs-mobile)
