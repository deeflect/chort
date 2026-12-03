# macOS updates

The signed Apple silicon app checks the [public release feed](https://github.com/deeflect/chort/releases/latest/download/mac-arm64.json) at startup, every ten minutes, and from **chort → Check for Updates…**. Electron's built-in Squirrel.Mac updater downloads the ZIP, checks its SHA-256 and size, verifies the app's signature, and offers Restart or Later. Restart waits for chort's core to save and stop; if saving fails, the app stays open. The normal DMG remains the installer.

After signing and notarizing `release/mac-arm64/chort.app`, stage the update assets:

```sh
node tools/make-mac-update.mjs release/mac-arm64/chort.app release/update-assets
```

The command verifies the bundle ID, code signature, and stapled notarization ticket. It creates `chort-<version>-mac-arm64.zip` with `ditto` and `mac-arm64.json` in the output directory. It will not overwrite an existing ZIP.

For release `v<version>` in **deeflect/chort**, upload the versioned ZIP, the branded `chort-<version>-mac-arm64.dmg`, and `mac-arm64.json` last. The feed points to the versioned ZIP and uses the tag's `latest/download` URL, so the release tag and app version must match. Keep old ZIP assets available for clients already downloading them. Do not publish an unsigned or unstapled app; Squirrel.Mac requires a signed app.
