import { spawn } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { DatasetProblem } from './case-store'
import type { CaseAnswers, CaseChange, ParticipantInputs } from './evaluation-case'
import {
  applyChange,
  buildParticipantRepository,
  writeInside,
  type RepositoryBases
} from './participant-repository'

const OUTPUT_TAIL = 16_000
const reportSchema = z.object({ checks: z.record(z.string(), z.boolean()) })

/** `unavailable` is no result: never a pass, and never counted as a failure either. */
export type TestOutcome =
  | { outcome: 'passed' | 'failed'; failedChecks: string[]; output: string }
  | { outcome: 'unavailable'; reason: string; output: string }

type Exit = { code: number | null; timedOut: boolean; error: string | null; output: string }

function runCommand(
  [program = '', ...args]: readonly string[],
  options: { cwd: string; home: string; report: string; timeoutSeconds: number }
): Promise<Exit> {
  return new Promise((done) => {
    const child = spawn(program === 'node' ? process.execPath : program, args, {
      cwd: options.cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        LANG: process.env.LANG,
        HOME: options.home,
        TMPDIR: options.home,
        // Inside the app, Node is Electron's own binary.
        ELECTRON_RUN_AS_NODE: '1',
        QUIRKY_CHECK_REPORT: options.report
      }
    })
    let output = ''
    let timedOut = false
    const stopAll = () => {
      try {
        if (child.pid) {
          process.kill(-child.pid, 'SIGKILL')
        }
      } catch {
        // The group has already ended.
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      stopAll()
    }, options.timeoutSeconds * 1000)
    const finish = (code: number | null, error: string | null) => {
      clearTimeout(timer)
      stopAll()
      done({ code, timedOut, error, output })
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        output = (output + text).slice(-OUTPUT_TAIL)
      })
    }
    child.once('error', (error) => finish(null, error.message))
    child.once('exit', (code) => finish(code, null))
  })
}

/**
 * Judges what the code does, so any correct fix passes. `directory` is evaluator-only: the hidden
 * tests are written there, and the caller must delete it.
 */
export async function runHiddenTests(
  directory: string,
  participant: ParticipantInputs,
  answers: CaseAnswers,
  submission: CaseChange | null,
  repositories: RepositoryBases
): Promise<TestOutcome> {
  const unavailable = (reason: string, output = ''): TestOutcome => ({
    outcome: 'unavailable',
    reason,
    output
  })
  const { runtime, minimumMajor } = participant.environment
  if (runtime === 'node' && minimumMajor && Number.parseInt(process.versions.node) < minimumMajor) {
    return unavailable('runtime_too_old')
  }
  const root = join(directory, 'repository')
  const home = join(directory, 'home')
  const report = join(directory, 'report.json')
  await Promise.all([mkdir(root), mkdir(home)])
  try {
    await buildParticipantRepository(root, participant, repositories)
    if (submission) {
      await applyChange(root, submission)
    }
    for (const { path, text } of answers.tests) {
      await writeInside(root, path, text)
    }
  } catch (error) {
    if (error instanceof DatasetProblem) {
      return unavailable(error.reason, error.detail ?? '')
    }
    throw error
  }
  const { timeoutSeconds, command, checks } = answers
  const { code, timedOut, error, output } = await runCommand(command, {
    cwd: root,
    home,
    report,
    timeoutSeconds
  })
  if (timedOut || error !== null || code === null) {
    return unavailable(timedOut ? 'timed_out' : 'test_crashed', error ?? output)
  }
  const reported = reportSchema.safeParse(
    await readFile(report, 'utf8').then(JSON.parse, () => null)
  )
  if (!reported.success || checks.some((id) => !Object.hasOwn(reported.data.checks, id))) {
    return unavailable('incomplete_report', output)
  }
  const failedChecks = checks.filter((id) => !reported.data.checks[id])
  return { outcome: failedChecks.length === 0 ? 'passed' : 'failed', failedChecks, output }
}
