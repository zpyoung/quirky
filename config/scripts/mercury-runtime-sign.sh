#!/bin/bash
# Signs one Mercury gateway Mach-O in place with the Developer ID identity from CSC_LINK, then
# notarizes it and writes {submissionId,status} and the notary log into <out-dir>.
# MERCURY_SIGN_REHEARSAL=1 accepts any imported identity and skips notarization, so its output can
# never pass verification; CI uses it to exercise the keychain path with a throwaway certificate.
set -euo pipefail

binary=${1:?usage: mercury-runtime-sign.sh <binary> <identifier> <out-dir>}
identifier=${2:?identifier required}
out_dir=${3:?out-dir required}
rehearsal=${MERCURY_SIGN_REHEARSAL:-0}

for name in CSC_LINK CSC_KEY_PASSWORD; do
  if [ -z "${!name:-}" ]; then
    echo "mercury-runtime: signing-env-missing: $name is not set" >&2
    exit 1
  fi
done
if [ "$rehearsal" != 1 ]; then
  for name in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID MERCURY_TEAM_ID; do
    if [ -z "${!name:-}" ]; then
      echo "mercury-runtime: signing-env-missing: $name is not set" >&2
      exit 1
    fi
  done
  if [ "$APPLE_TEAM_ID" != "$MERCURY_TEAM_ID" ]; then
    echo 'mercury-runtime: team-mismatch: the notarization team differs from the pinned team' >&2
    exit 1
  fi
fi

signing_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/mercury-sign.XXXXXX")
keychain="$signing_dir/mercury.keychain-db"
keychain_password=$(openssl rand -hex 24)
keychains=()
while IFS= read -r path; do
  keychains+=("$path")
done < <(security list-keychains -d user | sed -nE 's/^[[:space:]]*"([^"]+)"[[:space:]]*$/\1/p')
cleanup() {
  security list-keychains -d user -s ${keychains[@]+"${keychains[@]}"} 2>/dev/null || true
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf -- "${signing_dir:?}"
}
trap cleanup EXIT

umask 077
printf '%s' "$CSC_LINK" | base64 --decode > "$signing_dir/identity.p12"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
# codesign resolves the identity's chain through the user search list, not only --keychain.
security list-keychains -d user -s "$keychain" ${keychains[@]+"${keychains[@]}"}
security import "$signing_dir/identity.p12" -k "$keychain" -f pkcs12 \
  -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign >/dev/null
rm -f -- "$signing_dir/identity.p12"
unset CSC_LINK CSC_KEY_PASSWORD
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null

if [ "$rehearsal" = 1 ]; then
  identity=$(security find-identity -p codesigning "$keychain" | awk '/^ *1\)/ { print $2; exit }')
  timestamp=--timestamp=none
else
  identity=$(security find-identity -v -p codesigning "$keychain" |
    awk -v team="($MERCURY_TEAM_ID)" '/Developer ID Application:/ && index($0, team) { print $2; exit }')
  timestamp=--timestamp
fi
if [ -z "$identity" ]; then
  echo 'mercury-runtime: identity-missing: no usable signing identity for the pinned team' >&2
  exit 1
fi

codesign --force --sign "$identity" --keychain "$keychain" --options runtime "$timestamp" \
  --identifier "$identifier" "$binary"
codesign --verify --strict --verbose=2 "$binary"

if [ "$rehearsal" = 1 ]; then
  exit 0
fi

xcrun notarytool store-credentials mercury --keychain "$keychain" \
  --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" >/dev/null
unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID

/usr/bin/ditto -c -k --keepParent "$binary" "$signing_dir/notarize.zip"
xcrun notarytool submit "$signing_dir/notarize.zip" --keychain-profile mercury --keychain "$keychain" \
  --wait --timeout 60m --output-format json > "$signing_dir/submit.json"
submission=$(jq -er '.id | select(type == "string" and length > 0)' "$signing_dir/submit.json")
status=$(jq -er '.status' "$signing_dir/submit.json")
xcrun notarytool log "$submission" --keychain-profile mercury --keychain "$keychain" \
  "$out_dir/notarization-log.json"
jq -n --arg id "$submission" --arg status "$status" '{submissionId: $id, status: $status}' \
  > "$out_dir/notarization.json"
if [ "$status" != Accepted ]; then
  echo "mercury-runtime: not-notarized: notarization finished as $status" >&2
  exit 1
fi
