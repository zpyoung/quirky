#!/bin/bash
set -euo pipefail

signing_dir=$(mktemp -d)
keychain="$signing_dir/quirkyd.keychain-db"
keychain_password=$(openssl rand -hex 24)
keychains=()
while IFS= read -r path; do
  keychains+=("$path")
done < <(security list-keychains -d user | sed -nE 's/^[[:space:]]*"([^"]+)"[[:space:]]*$/\1/p')
cleanup() {
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf -- "${signing_dir:?}"
}
trap cleanup EXIT

printf '%s' "$CSC_LINK" | base64 --decode > "$signing_dir/developer-id.p12"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
# Explicit --keychain selects the signing identity, but codesign also resolves its chain
# through the user keychain search list. Deleting the temporary keychain removes it from that list.
security list-keychains -d user -s "$keychain" ${keychains[@]+"${keychains[@]}"}
security import "$signing_dir/developer-id.p12" -k "$keychain" -f pkcs12 \
  -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application:/ && !found { print $2; found=1 }')
if [ -z "$identity" ]; then
  echo 'The standalone signing keychain has no valid Developer ID Application identity' >&2
  exit 1
fi

xcrun notarytool store-credentials quirkyd --keychain "$keychain" \
  --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID"
unset CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
QUIRKYD_SIGN_IDENTITY="$identity" QUIRKYD_SIGN_KEYCHAIN="$keychain" \
  node config/scripts/pack-quirkyd-standalone.mjs --notarize
