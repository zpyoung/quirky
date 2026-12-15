#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { assertAppleSiliconHost } from './macos-arm64.cjs'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const sourcePath = path.join(repoRoot, 'native', 'keyboard-layout-macos', 'main.swift')
const defaultOutputPath = path.join(
  repoRoot,
  'native',
  'keyboard-layout-macos',
  '.build',
  'release',
  'quirky-keyboard-layout'
)

if (process.platform !== 'darwin') {
  process.exit(0)
}
assertAppleSiliconHost()

const args = process.argv.slice(2)
const outputPath = readArg('--output') ?? defaultOutputPath
mkdirSync(path.dirname(outputPath), { recursive: true })
execFileSync('swiftc', ['-O', sourcePath, '-target', 'arm64-apple-macosx11.0', '-o', outputPath], {
  stdio: 'inherit'
})
chmodSync(outputPath, 0o755)

function readArg(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
