#!/usr/bin/env node
// Seals freshly built macOS helpers so CI can trust, or discard, a cached copy of them.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RUST_HELPERS } from './build-rust-helpers-macos.mjs'
import { macArm64BinaryProblem } from './macos-arm64.cjs'

// paths stay logical: SwiftPM makes `.build/release` a symlink, a cache restore makes it a directory
const HELPERS = [
  {
    output: 'native/computer-use-macos/.build/release/Quirky Computer Use.app',
    executable: 'Contents/MacOS/quirky-computer-use-macos',
    signedBundle: true
  },
  { output: 'native/keyboard-layout-macos/.build/release/quirky-keyboard-layout' },
  { output: 'native/notification-status-macos/.build/release/quirky-notification-status' },
  { output: 'native/socket-owner-macos/.build/release/quirky-socket-owner' },
  ...Object.values(RUST_HELPERS).map(({ crateName, optional }) => ({
    output: `native/${crateName}/.build/darwin-arm64`,
    executable: crateName,
    optional
  }))
]

function codesignProblem(bundle) {
  const result = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
    encoding: 'utf8'
  })
  return result.status === 0
    ? null
    : `codesign rejected ${bundle}: ${result.error?.message ?? result.stderr.trim()}`
}

function resolvesInside(link, directory) {
  try {
    const target = realpathSync(link)
    return target === directory || target.startsWith(`${directory}${sep}`)
  } catch {
    return false
  }
}

// only a link between `.build` and the output may stay, and only while it resolves within `.build`
function strayLink(root, output) {
  const names = output.split('/')
  const buildDepth = names.indexOf('.build') + 1
  let build
  for (let depth = buildDepth; depth <= names.length; depth += 1) {
    const path = join(root, ...names.slice(0, depth))
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) {
      return null
    }
    const between = depth > buildDepth && depth < names.length
    if (stat.isSymbolicLink() && !(between && resolvesInside(path, build))) {
      return path
    }
    if (depth === buildDepth) {
      build = realpathSync(path)
    }
  }
  return null
}

function helperProblem(root, { output, executable = '', optional, signedBundle }, checks) {
  const binary = join(root, output, executable)
  const stat = lstatSync(binary, { throwIfNoEntry: false })
  if (!stat) {
    return optional ? null : `${binary} is missing`
  }
  if (!stat.isFile() || (stat.mode & 0o111) === 0) {
    return `${binary} is not an executable file`
  }
  return (
    checks.binaryProblem(binary) ??
    (signedBundle ? checks.signatureProblem(join(root, output)) : null)
  )
}

function recordEntry(root, output, files, path = output) {
  const absolute = join(root, path)
  const stat = lstatSync(absolute, { throwIfNoEntry: false })
  if (!stat) {
    return
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(absolute).sort()) {
      recordEntry(root, output, files, `${path}/${name}`)
    }
  } else if (stat.isSymbolicLink()) {
    if (!resolvesInside(absolute, realpathSync(join(root, output)))) {
      throw new Error(`${absolute} is a link that leaves ${output}`)
    }
    files[path] = `link ${readlinkSync(absolute)}`
  } else {
    const digest = createHash('sha256').update(readFileSync(absolute)).digest('hex')
    files[path] = `${stat.mode.toString(8)} ${digest}`
  }
}

function inspectHelpers(
  root,
  { binaryProblem = macArm64BinaryProblem, signatureProblem = codesignProblem }
) {
  const files = {}
  for (const helper of HELPERS) {
    const link = strayLink(root, helper.output)
    if (link) {
      throw new Error(`${link} is a link that cannot be trusted`)
    }
    // walked before any tool runs, so lipo and codesign never follow a link out of the output
    recordEntry(root, helper.output, files)
    const problem = helperProblem(root, helper, { binaryProblem, signatureProblem })
    if (problem) {
      throw new Error(problem)
    }
  }
  return files
}

/** Writes `manifest` only when every required helper, and any optional one present, is valid. */
export function sealHelpers({ root, manifest, ...checks }) {
  rmSync(manifest, { force: true })
  writeFileSync(manifest, JSON.stringify({ files: inspectHelpers(root, checks) }))
}

/** Throws unless the helpers are valid and identical, bytes and modes, to the sealed ones. */
export function verifyHelpers({ root, manifest, ...checks }) {
  const sealed = JSON.parse(readFileSync(manifest, 'utf8')).files
  const current = inspectHelpers(root, checks)
  const changed = Object.keys({ ...sealed, ...current }).filter(
    (path) => sealed[path] !== current[path]
  )
  if (changed.length > 0) {
    throw new Error(`helpers differ from the manifest: ${changed.join(', ')}`)
  }
}

/** Removes the cached helper outputs and their manifest, so the next build starts without them. */
export function cleanHelpers({ root, manifest }) {
  for (const { output } of HELPERS) {
    const link = strayLink(root, output)
    if (link) {
      unlinkSync(link)
    } else {
      rmSync(join(root, output), { recursive: true, force: true })
    }
  }
  rmSync(manifest, { force: true })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2]
  const run = { seal: sealHelpers, verify: verifyHelpers, clean: cleanHelpers }[action]
  try {
    if (!run || !process.env.RUNNER_TEMP) {
      throw new Error('usage: RUNNER_TEMP=<dir> ci-packaged-native-helpers.mjs seal|verify|clean')
    }
    run({
      root: resolve(import.meta.dirname, '../..'),
      manifest: join(process.env.RUNNER_TEMP, 'ci-native-helpers.json')
    })
    console.log(`[ci-native-helpers] ${action} OK`)
  } catch (error) {
    console.error(`[ci-native-helpers] ${error.message}`)
    process.exitCode = 1
  }
}
