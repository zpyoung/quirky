#!/usr/bin/env node
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary } from './rust-binary-build.mjs'

const repoRoot = resolve(import.meta.dirname, '../..')
const wrapperScript = 'config/scripts/build-rust-helpers-macos.mjs'

/** The Rust helpers shipped in `Quirky.app/Contents/Resources/bin`. */
export const RUST_HELPERS = {
  sidecar: {
    crateName: 'quirky-sidecar',
    wrapperScript,
    fallbackLabel: 'Node watcher',
    optional: true
  },
  terminalHost: {
    crateName: 'quirky-terminal-host',
    wrapperScript,
    optional: false
  }
}

export function buildRustHelper(helper) {
  const output = join(
    repoRoot,
    'native',
    helper.crateName,
    '.build',
    'darwin-arm64',
    helper.crateName
  )
  return buildRustBinary(helper, output)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'darwin') {
    process.exit(0)
  }
  for (const helper of Object.values(RUST_HELPERS)) {
    const output = buildRustHelper(helper)
    if (output) {
      console.log(`[native-build] ${helper.crateName} -> ${output}`)
    }
  }
}
