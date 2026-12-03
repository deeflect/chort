#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
identity="${APPLE_SIGNING_IDENTITY:?Set APPLE_SIGNING_IDENTITY to your Developer ID Application identity}"
app='release/mac-arm64/chort.app'
dmg="release/chort-$(node -p 'require("./package.json").version')-mac-arm64.dmg"

if [[ -n "${APPLE_CREDENTIALS_FILE:-}" ]]; then
  set -a
  . "$APPLE_CREDENTIALS_FILE"
  set +a
fi
: "${APPLE_API_KEY_PATH:?Apple notary API key path required}"
: "${APPLE_API_KEY:?Apple notary API key ID required}"
: "${APPLE_API_ISSUER:?Apple notary API issuer required}"

npm run app:build -- --dir --config.mac.identity="$identity" --config.mac.notarize=false --config.forceCodeSigning=true
codesign --verify --deep --strict "$app"

submission_zip="$(mktemp -d)/chort-app.zip"
trap 'rm -rf "$(dirname "$submission_zip")"' EXIT
ditto -c -k --keepParent "$app" "$submission_zip"
xcrun notarytool submit "$submission_zip" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait
xcrun stapler staple "$app"
xcrun stapler validate "$app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute --verbose=4 "$app"

npx electron-builder --prepackaged "$app" --mac dmg --config.mac.identity="$identity" --config.mac.notarize=false --config.forceCodeSigning=true
codesign --sign "Developer ID Application: $identity" --timestamp "$dmg"
xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=4 "$dmg"
node tools/make-mac-update.mjs "$app" release/update-assets
