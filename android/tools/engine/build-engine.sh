#!/bin/bash
# Bundles the desktop torrent engine (desktop/release/app/torrent-worker.mjs)
# with the phone's casting (cast.ts, with desktop/src/main/cast) and downloads
# (downloads.ts, with desktop/src/main/downloads) into one file for the Node
# runtime inside the Android app, and the repacker's thread into another.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE/../../../desktop/release/app"
npx --yes esbuild@0.25.10 $HERE/main.mjs --bundle --platform=node --format=esm --target=node18 \
  --alias:webrtc-polyfill=$HERE/webrtc-stub.mjs \
  --alias:electron=$HERE/electron-stub.mjs \
  --external:utp-native --external:bufferutil --external:utf-8-validate --external:fs-native-extensions \
  --banner:js="import { createRequire as __hoshiCreateRequire } from 'node:module'; const require = __hoshiCreateRequire(import.meta.url);" \
  --outfile=$HERE/../../android/app/src/main/assets/nodejs-project/main.mjs --log-level=warning
npx --yes esbuild@0.25.10 $HERE/repack.ts --bundle --platform=node --format=esm --target=node18 --minify \
  --banner:js="import { createRequire as __hoshiCreateRequire } from 'node:module'; const require = __hoshiCreateRequire(import.meta.url);" \
  --outfile=$HERE/../../android/app/src/main/assets/nodejs-project/repack.mjs --log-level=warning
