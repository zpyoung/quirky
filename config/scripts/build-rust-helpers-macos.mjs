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
    fallbackLabel: 'Node daemon',
    optional: false
  }
}

/** Where a helper's build lands; packaging copies `.build/darwin-${arch}` into `Resources/bin`. */
export function rustHelperBuildOutput(helper, arch = process.arch) {
  return join(repoRoot, 'native', helper.crateName, '.build', `darwin-${arch}`, helper.crateName)
}

export function buildRustHelper(helper, arch = process.arch) {
  return buildRustBinary(helper, rustHelperBuildOutput(helper, arch), arch, {
    optional: helper.optional
  })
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
