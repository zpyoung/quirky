import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** Selected mobile test files the JSON report never mentioned; a run that skipped one must not pass. */
export function unreportedMobileTests(directory, files, report) {
  const collected = new Set(
    (report.testResults ?? []).map(({ name }) => path.resolve(directory, name))
  )
  return files.filter((file) => !collected.has(path.resolve(directory, file)))
}

/** Runs mobile tests under mobile's own Vitest install; `files` are relative to mobile/. */
export async function runMobileTests({ root, env, runProcess, timeoutMs }, files, workers) {
  const directory = path.join(root, 'mobile')
  const vitest = path.join(directory, 'node_modules', 'vitest', 'vitest.mjs')
  if (!statSync(vitest, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(
      'Mobile Vitest is missing. Run `pnpm --dir mobile install --frozen-lockfile` and rerun.'
    )
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'quirky-check-changed-mobile-'))
  try {
    const reportFile = path.join(scratch, 'results.json')
    const result = await runProcess(
      {
        program: process.execPath,
        args: [
          vitest,
          'run',
          '--config',
          'vitest.config.ts',
          workers,
          '--reporter=default',
          '--reporter=json',
          `--outputFile=${reportFile}`,
          ...files.map((file) => `./${file}`)
        ],
        cwd: directory,
        env,
        timeoutMs
      },
      'tail'
    )
    if (result.code !== 0 || result.timedOut) {
      return result
    }
    let report
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'))
    } catch (error) {
      throw new Error(`Could not read the mobile Vitest JSON report: ${error.message}`)
    }
    const missing = unreportedMobileTests(realpathSync(directory), files, report)
    if (missing.length > 0) {
      throw new Error(['Mobile Vitest did not report these selected files:', ...missing].join('\n'))
    }
    return result
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
