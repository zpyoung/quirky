#!/usr/bin/env bash
set -euo pipefail

root="$RUNNER_TEMP/macos-release-candidate"
assets="$PWD/dist"
mkdir -p "$root"/{previous,installer,mount}
previous="$(node config/scripts/latest-stable-release.mjs)"
[[ -n "$previous" && "$previous" != "$TAG" ]]

# Use the updater manifest to identify the exact ZIP users will receive.
zip="$(node --input-type=module - "$assets/latest-mac.yml" <<'NODE'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
const manifest = parse(readFileSync(process.argv[2], 'utf8'))
const archives = manifest.files.filter(({ url }) => /^[0-9A-Za-z_.-]+\.zip$/.test(url))
if (archives.length !== 1) throw new Error('Expected one candidate ZIP in the update manifest')
console.log(archives[0].url)
NODE
)"
gh release download "$previous" --pattern '*-arm64-mac.zip' --dir "$root/previous"
node --input-type=module - "$assets" "$zip" "${TAG#v}" <<'NODE'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
const [root, zip, version] = process.argv.slice(2)
const manifest = parse(readFileSync(join(root, 'latest-mac.yml'), 'utf8'))
if (manifest.version !== version) throw new Error('Update manifest version does not match the cut')
const expected = manifest.files.find(({ url }) => url === zip)?.sha512
const hash = createHash('sha512')
for await (const chunk of createReadStream(join(root, zip))) hash.update(chunk)
if (hash.digest('base64') !== expected) throw new Error(`Update manifest digest mismatch for ${zip}`)
NODE

previous_zips=("$root"/previous/*-arm64-mac.zip)
[[ "${#previous_zips[@]}" == 1 && -s "${previous_zips[0]}" ]]
ditto -x -k "${previous_zips[0]}" "$root/previous"
hdiutil attach "$assets/quirky-macos-arm64.dmg" -nobrowse -readonly -mountpoint "$root/mount"
trap 'hdiutil detach "$root/mount"' EXIT
ditto "$root/mount/Quirky.app" "$root/installer/Quirky.app"
hdiutil detach "$root/mount"
trap - EXIT

for app in "$root/installer/Quirky.app" "$root/previous/Quirky.app"; do
  codesign --verify --deep --strict "$app"
  signature="$(codesign -dv --verbose=2 "$app" 2>&1)"
  grep -qxF "TeamIdentifier=${APPLE_TEAM_ID:?}" <<<"$signature"
  grep -qxF 'Identifier=com.zpyoung.quirky' <<<"$signature"
  test -x "$app/Contents/MacOS/Quirky"
done
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$root/installer/Quirky.app/Contents/Info.plist")" == "${TAG#v}" ]]

{
  echo "QUIRKY_MAC_PACKAGED_EXECUTABLE=$root/installer/Quirky.app/Contents/MacOS/Quirky"
  echo "QUIRKY_RELEASE_INSTALLED_EXECUTABLE=$root/previous/Quirky.app/Contents/MacOS/Quirky"
  echo "QUIRKY_RELEASE_CANDIDATE_ZIP=$assets/$zip"
  echo "QUIRKY_RELEASE_CANDIDATE_VERSION=${TAG#v}"
  echo "QUIRKY_RELEASE_PREVIOUS_VERSION=${previous#v}"
} >> "$GITHUB_ENV"
