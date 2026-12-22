import { statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { claudeChecks } from './claude-checks.mjs'
import { localChecks } from './local-checks.mjs'
import { readVersions, runChecks } from './probe-run.mjs'
import { allChecksWork, buildResults, formatSummary, saveResults } from './probe-results.mjs'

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

/** Runs the probe, prints and saves what it found, and resolves with the exit code. */
export async function runProbe({
  command = findPiBolt(),
  checks = [...localChecks, ...claudeChecks],
  resultsDir = path.join(import.meta.dirname, 'results'),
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
  let outcomes
  try {
    outcomes = await runChecks(checks, { command, signal })
  } catch (error) {
    if (!signal?.aborted) {
      throw error
    }
    print('Interrupted. No results were saved.')
    return 1
  }
  const results = buildResults({ ...versions, checks: outcomes })
  print(formatSummary(results))
  try {
    const file = saveResults(results, { directory: resultsDir, homeDir, userName })
    print(`Saved ${path.relative(process.cwd(), file)}`)
  } catch (error) {
    print(error.message)
    return 1
  }
  return allChecksWork(results) ? 0 : 1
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
  const exitCode = await runProbe({ signal: interrupt.signal })
  if (interruptedCode) {
    // the abandoned check can still hold timers that would keep node alive
    process.exit(interruptedCode)
  }
  process.exitCode = exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runAsCommand()
}
