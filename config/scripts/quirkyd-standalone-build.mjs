import { chmodSync, copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import {
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_STANDALONE_CLI,
  QUIRKYD_STANDALONE_FILENAME,
  QUIRKYD_STANDALONE_HELPERS
} from '../../src/shared/quirkyd-artifacts.ts'
import { BUN_STANDALONE_INTERPRETER_ARGS } from '../../src/shared/bun-compiled-executable.ts'
import { buildRustHelper, RUST_HELPERS } from './build-rust-helpers-macos.mjs'
import { describeProcessFailure } from './process-failure-message.mjs'

export function buildStandaloneQuirkyd({ root, outDir, target, serverEntry }) {
  const arch = target === 'darwin-arm64' ? 'arm64' : 'x64'
  const bunTarget = arch === 'arm64' ? 'bun-darwin-arm64' : 'bun-darwin-x64-baseline'
  const executable = join(outDir, QUIRKYD_STANDALONE_FILENAME)
  const compile = runProcessSync({
    program: 'bun',
    args: [
      'build',
      serverEntry,
      '--compile',
      `--target=${bunTarget}`,
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      '--outfile',
      executable,
      ...['electron', 'node-pty', '@parcel/watcher', 'fsevents', 'cpu-features'].flatMap((name) => [
        '--external',
        name
      ])
    ],
    cwd: root,
    timeoutMs: null
  })
  if (compile.code !== 0) {
    throw new Error(`Bun could not compile quirkyd:\n${describeProcessFailure(compile)}`)
  }
  unlinkSync(serverEntry)
  chmodSync(executable, 0o755)

  mkdirSync(join(outDir, 'bin'), { recursive: true })
  for (const helper of Object.values(RUST_HELPERS)) {
    const source = buildRustHelper(helper, arch)
    if (!source) {
      throw new Error(`Standalone quirkyd requires ${helper.crateName} for ${target}`)
    }
    const destination = join(outDir, 'bin', helper.crateName)
    copyFileSync(source, destination)
    chmodSync(destination, 0o755)
  }
  for (const filename of [QUIRKYD_STANDALONE_FILENAME, ...QUIRKYD_STANDALONE_HELPERS]) {
    const path = join(outDir, filename)
    const architecture = runProcessSync({ program: 'lipo', args: ['-archs', path] })
    const expected = arch === 'x64' ? 'x86_64' : arch
    if (architecture.code !== 0 || architecture.stdout.trim() !== expected) {
      throw new Error(`${path} must contain exactly the ${expected} slice`)
    }
  }
  writeFileSync(
    join(outDir, QUIRKYD_STANDALONE_CLI),
    `#!/bin/sh\nset -eu\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nunset NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE ELECTRON_RUN_AS_NODE\nBUN_BE_BUN=1 exec "$root/${QUIRKYD_STANDALONE_FILENAME}" ${BUN_STANDALONE_INTERPRETER_ARGS.join(' ')} "$root/${QUIRKYD_CLI_ENTRY_FILENAME}" "$@"\n`,
    { mode: 0o755 }
  )
}
