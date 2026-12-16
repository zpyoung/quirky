#!/usr/bin/env node
// Builds the quirky-notification-status helper binary.
//
// The helper reads UNUserNotificationCenter settings for the app it ships
// inside (see native/notification-status-macos/main.swift). The target
// CFBundleIdentifier is embedded as a __TEXT,__info_plist section so every
// later `codesign --force` pass (electron-builder's signing, the dev runner's
// ad-hoc deep sign) derives the correct code identifier automatically —
// macOS keys notification records to that identifier.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assertAppleSiliconHost } from './macos-arm64.cjs'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const sourcePath = path.join(repoRoot, 'native', 'notification-status-macos', 'main.swift')
const defaultOutputPath = path.join(
  repoRoot,
  'native',
  'notification-status-macos',
  '.build',
  'release',
  'quirky-notification-status'
)

if (process.platform !== 'darwin') {
  process.exit(0)
}
assertAppleSiliconHost()

const args = process.argv.slice(2)
const bundleId = readArg('--bundle-id') ?? 'com.zpyoung.quirky'
const outputPath = readArg('--output') ?? defaultOutputPath
const workDir = mkdtempSync(path.join(tmpdir(), 'quirky-notification-status-'))
try {
  const plistPath = path.join(workDir, 'Info.plist')
  writeFileSync(plistPath, embeddedInfoPlist(bundleId), 'utf8')
  mkdirSync(path.dirname(outputPath), { recursive: true })
  execFileSync(
    'swiftc',
    [
      '-O',
      sourcePath,
      '-target',
      'arm64-apple-macosx11.0',
      '-o',
      outputPath,
      '-Xlinker',
      '-sectcreate',
      '-Xlinker',
      '__TEXT',
      '-Xlinker',
      '__info_plist',
      '-Xlinker',
      plistPath
    ],
    { stdio: 'inherit' }
  )
  chmodSync(outputPath, 0o755)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

function readArg(name) {
  const index = args.indexOf(name)
  return index !== -1 ? args[index + 1] : undefined
}

function embeddedInfoPlist(identifier) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${identifier}</string>
  <key>CFBundleName</key>
  <string>quirky-notification-status</string>
</dict>
</plist>
`
}
