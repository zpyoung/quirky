import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { withLocalCheckLock } from './local-check-lock.mjs'
import { runE2eTypecheck } from './run-e2e-typecheck.mjs'
import {
  diffCounts,
  parseCountBaseline,
  pruneCountBaseline,
  totalCount
} from './ratchet-baseline.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

// Ratchet on type errors under tests/. tests/ has never been typechecked, so a spec can import a
// helper that doesn't exist (convertThenRetire, #30231) and nothing notices until a host-gated
// lane runs it. Counts per file may only go down.

const BASELINE_PATH = 'config/e2e-typecheck-baseline.txt'
const HEADER = [
  '# Type errors per file under tests/ (pnpm typecheck:e2e).',
  '# This is a RATCHET: counts may only go DOWN. Fix the errors in a file you touch.',
  '# Prune after a fix: pnpm check:e2e-typecheck-ratchet --prune'
]

// Only tests/ rows: errors in imported mobile/ sources depend on whether
// those workspaces are installed, which differs between CI jobs.
const TEST_ERROR_ROW = /^(tests\/[^(\s]+)\(\d+,\d+\): error TS\d+:/
const CONFIG_ERROR_ROW = /^(?:.+\.json\(\d+,\d+\): )?error TS\d+:/m

export function countTestTypeErrors(compilerOutput) {
  const counts = new Map()
  for (const line of compilerOutput.split(/\r?\n/)) {
    const match = TEST_ERROR_ROW.exec(line)
    if (match) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
    }
  }
  return counts
}

/**
 * @param {string} [root]
 * @param {string} [arg]
 * @param {string} [compilerOutput]
 * @param {Set} [changedTests]
 * @returns {number}
 */
export function main(
  root = process.cwd(),
  arg = undefined,
  compilerOutput = runE2eTypecheck({ root }).output,
  changedTests
) {
  // Supplied output bypasses the collector's run checks; refuse config/compiler failures here too.
  if (CONFIG_ERROR_ROW.test(compilerOutput)) {
    console.error(
      'e2e-typecheck output contains a compiler or config error; refusing to ratchet it.'
    )
    return 1
  }
  const current = countTestTypeErrors(compilerOutput)
  if (arg === '--prune') {
    const total = pruneCountBaseline(root, BASELINE_PATH, HEADER, current)
    console.log(`e2e-typecheck baseline pruned to ${total}.`)
    return 0
  }
  const baselineFile = path.join(root, BASELINE_PATH)
  const baseline = parseCountBaseline(
    fs.existsSync(baselineFile) ? fs.readFileSync(baselineFile, 'utf8') : ''
  )
  const { grown, shrunk } = diffCounts(current, baseline)
  const scoped = changedTests
  const growth = scoped ? grown.filter(({ file }) => scoped.has(file)) : grown
  const shrinkage = scoped ? shrunk.filter(({ file }) => scoped.has(file)) : shrunk
  for (const { file, now, allowed } of growth) {
    console.error(`${file}: ${now} type error(s), baseline allows ${allowed}.`)
  }
  if (growth.length > 0) {
    const grownFiles = new Set(growth.map(({ file }) => file))
    for (const line of compilerOutput.split(/\r?\n/)) {
      const match = TEST_ERROR_ROW.exec(line)
      if (match && grownFiles.has(match[1])) {
        console.error(line)
      }
    }
    console.error(`See the errors with: pnpm typecheck:e2e`)
  }
  for (const { file, now, allowed } of shrinkage) {
    console.error(`${file}: now ${now}, baseline ${allowed}.`)
  }
  if (shrinkage.length > 0) {
    console.error('The baseline may only shrink. Fix it: pnpm check:e2e-typecheck-ratchet --prune')
  }
  if (growth.length + shrinkage.length > 0) {
    return 1
  }
  if (changedTests) {
    console.log(`e2e-typecheck ratchet OK for ${changedTests.size} changed test source file(s).`)
  } else {
    console.log(`e2e-typecheck ratchet OK — ${totalCount(current)} grandfathered error(s).`)
  }
  return 0
}

function readChangedPaths(fileList) {
  const paths = fs.readFileSync(fileList, 'utf8').split('\0')
  if (
    paths.includes('config/tsconfig.e2e.json') ||
    paths.includes('config/e2e-typecheck-baseline.txt')
  ) {
    return undefined
  }
  return new Set(paths.filter((file) => file.startsWith('tests/') && /\.tsx?$/.test(file)))
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await withLocalCheckLock(
      () => {
        const [mode, fileList, ...extra] = process.argv.slice(2)
        if (mode === '--changed-files' && fileList && !extra.length) {
          const changed = readChangedPaths(fileList)
          if (!changed || changed.size > 0) {
            process.exitCode = main(process.cwd(), undefined, undefined, changed)
          }
        } else if ((!mode || mode === '--prune') && !fileList) {
          process.exitCode = main(process.cwd(), mode)
        } else {
          throw new Error(
            'Use --changed-files <NUL-delimited file list>, --prune, or no arguments.'
          )
        }
      },
      { entrypoint: true }
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
