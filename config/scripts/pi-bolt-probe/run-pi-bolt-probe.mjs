import { statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { skipped } from './check-outcomes.mjs'
import { claudeChecks } from './claude-checks.mjs'
import { readExpectedResults, resultDifferences } from './expected-results.mjs'
import { extensionBuildDigest } from './extension-build.mjs'
import { localChecks } from './local-checks.mjs'
import { EXTENSION_PATH, readVersions, runChecks } from './probe-run.mjs'
import { buildResults, formatSummary, nothingFailed, saveResults } from './probe-results.mjs'

const COMMITTED_RESULTS_DIR = path.join(import.meta.dirname, 'results')

function isExecutableFile(file) {
  try {
    const stats = statSync(file)
    return stats.isFile() && (stats.mode & 0o111) !== 0
  } catch {
    return false
  }
}

export function findPiBolt(searchPath = process.env.PATH ?? '') {
  const candidates = searchPath
    .split(path.delimiter)
    .filter(Boolean)
    .map((directory) => path.resolve(directory, 'pi-bolt'))
  return candidates.find(isExecutableFile) ?? null
}

const skipPaidCheck = (check) => ({
  ...check,
  run: async () => skipped('it uses a paid Claude plan and was not asked for with --claude')
})

/**
 * Runs the probe, prints and saves what it found, and resolves with the exit code.
 *
 * Checks that use Claude are recorded as skipped unless `claude` is set. With `expectedDir`, the
 * run succeeds when it matches the results committed there, including the failures they record.
 */
export async function runProbe({
  command = findPiBolt(),
  checks = [...localChecks, ...claudeChecks],
  claude = false,
  resultsDir = COMMITTED_RESULTS_DIR,
  expectedDir,
  print = console.log,
  homeDir,
  userName,
  signal
} = {}) {
  if (!command) {
    print(
      "pi-bolt isn't installed. Install it with `curl -fsSL https://pi-bolt.opensec.in/install.sh | sh`, then run this again."
    )
    return 2
  }
  const versions = await readVersions(command)
  if (!versions) {
    print("Couldn't read both versions from `pi-bolt --version`.")
    return 2
  }
  const chosen = checks.map((check) =>
    check.model === 'claude' && !claude ? skipPaidCheck(check) : check
  )
  // read before saving, which can replace the very file this run is compared with
  const expected = expectedDir && readExpectedResults(expectedDir, versions)
  let outcomes
  try {
    outcomes = await runChecks(chosen, { command, signal })
  } catch (error) {
    if (!signal?.aborted) {
      throw error
    }
    print('Interrupted. No results were saved.')
    return 1
  }
  const results = buildResults({
    ...versions,
    extensionBuild: extensionBuildDigest(EXTENSION_PATH),
    checks: outcomes
  })
  print(formatSummary(results))
  try {
    const file = saveResults(results, { directory: resultsDir, homeDir, userName })
    print(`Saved ${path.relative(process.cwd(), file)}`)
  } catch (error) {
    print(error.message)
    return 1
  }
  if (!expected) {
    return nothingFailed(results) ? 0 : 1
  }
  const differences = resultDifferences(expected, results)
  print(
    differences.length === 0
      ? 'This matches the committed results.'
      : ['This differs from the committed results:', ...differences].join('\n  ')
  )
  return differences.length === 0 ? 0 : 1
}

/** The probe's options from its command line. */
export function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      claude: { type: 'boolean', default: false },
      expect: { type: 'boolean', default: false },
      'pi-bolt': { type: 'string' },
      'results-dir': { type: 'string' }
    }
  })
  return {
    claude: values.claude,
    ...(values.expect && { expectedDir: COMMITTED_RESULTS_DIR }),
    ...(values['pi-bolt'] && { command: path.resolve(values['pi-bolt']) }),
    ...(values['results-dir'] && { resultsDir: path.resolve(values['results-dir']) })
  }
}

async function runAsCommand() {
  const interrupt = new AbortController()
  let interruptedCode
  for (const [name, code] of Object.entries({ SIGINT: 130, SIGTERM: 143 })) {
    process.on(name, () => {
      if (interruptedCode) {
        process.exit(code)
      }
      interruptedCode = code
      interrupt.abort()
    })
  }
  const exitCode = await runProbe({
    ...readOptions(process.argv.slice(2)),
    signal: interrupt.signal
  })
  if (interruptedCode) {
    // the abandoned check can still hold timers that would keep node alive
    process.exit(interruptedCode)
  }
  process.exitCode = exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runAsCommand()
}
