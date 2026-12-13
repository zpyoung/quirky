// The Shepherd journey's bot sessions: Claude bot chats whose CLI is journey-bot-claude-stub.cjs,
// found first on the launch PATH. The stub reads one config file the spec writes once the bots
// exist, and appends every tool call, git step and reply to a trace the spec reads back.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveCliCommand } from '../../../src/shared/node-cli-command-resolution'
import { expect } from '../helpers/quirky-app'

const STUB_SCRIPT = path.join(
  process.cwd(),
  'tests',
  'e2e',
  'mercury-signed',
  'journey-bot-claude-stub.cjs'
)
const SYSTEM_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

export const PR6 = {
  head: '1401959bc662d71c19935b879efb5516a327f434',
  url: 'https://github.com/zpyoung/mercury-hermes-rust-rewrite/pull/6',
  apiBase: 'https://api.github.com/repos/zpyoung/mercury-hermes-rust-rewrite',
  changedFile: 'packaging/quirky/DIVERGENCES.md'
} as const

export const RESULT_SUMMARY = 'checked out existing PR #6 for verification'

export type JourneyBotConfig = {
  traceLog: string
  scratchDir: string
  pr6Dir: string
  pinnedHead: string
  prUrl: string
  apiBase: string
  changedFile: string
  resultSummary: string
  implementerBotId: string
  shepherdBotId: string
}

export type JourneyBots = {
  dir: string
  configPath: string
  traceLog: string
  launchEnv: { PATH: string }
  configure(ids: { implementerBotId: string; shepherdBotId: string }): JourneyBotConfig
  trace(): TraceEntry[]
  dispose(): void
}

export type TraceEntry = {
  at: number
  sessionId: string
  step?: string
  verb?: string
  args?: unknown
  output?: { ok: boolean; result?: unknown; error?: { code: string; message: string } }
  git?: string[]
  [key: string]: unknown
}

/** Dirs a login shell puts ahead of the launch PATH on macOS (path_helper). */
function loginShellPathDirs(): string[] {
  const files = [
    '/etc/paths',
    ...(existsSync('/etc/paths.d') ? readdirSync('/etc/paths.d') : []).map((name) =>
      path.join('/etc/paths.d', name)
    )
  ]
  return files.flatMap((file) =>
    existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
  )
}

/**
 * The read-only copy of fork PR #6 the workflow fetched: its API metadata and its head commit's
 * objects. Fails by name when the workflow didn't provide it; the journey has no other source.
 */
export function requirePr6Copy(): string {
  const dir = process.env.QUIRKY_JOURNEY_PR6_DIR
  expect(dir, 'the workflow fetches fork PR #6 into QUIRKY_JOURNEY_PR6_DIR').toBeTruthy()
  for (const name of ['pull.json', 'files.json', 'check-runs.json', 'source.git']) {
    expect(existsSync(path.join(String(dir), name)), `QUIRKY_JOURNEY_PR6_DIR has ${name}`).toBe(
      true
    )
  }
  return String(dir)
}

export function createJourneyBots(pr6Dir: string): JourneyBots {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quirky-journey-bots-'))
  const bin = path.join(dir, 'bin')
  const scratchDir = path.join(dir, 'worktrees')
  mkdirSync(bin)
  mkdirSync(scratchDir)
  const emptyHome = path.join(dir, 'empty-home')
  mkdirSync(emptyHome)
  // a real claude anywhere a login shell looks would be launched instead of the stub
  const shadowing = resolveCliCommand('claude', {
    pathEnv: [...SYSTEM_DIRS, ...loginShellPathDirs()].join(path.delimiter),
    homePath: emptyHome
  })
  expect(
    path.isAbsolute(shadowing),
    `a system-wide claude at ${shadowing} would shadow the stub`
  ).toBe(false)
  const configPath = path.join(dir, 'config.json')
  const traceLog = path.join(dir, 'trace.jsonl')
  writeFileSync(traceLog, '')
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  const command = path.join(bin, 'claude')
  writeFileSync(
    command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(STUB_SCRIPT)} ${quote(configPath)} "$@"\n`
  )
  chmodSync(command, 0o755)
  const configure = (ids: { implementerBotId: string; shepherdBotId: string }) => {
    const config: JourneyBotConfig = {
      traceLog,
      scratchDir,
      pr6Dir,
      pinnedHead: PR6.head,
      prUrl: PR6.url,
      apiBase: PR6.apiBase,
      changedFile: PR6.changedFile,
      resultSummary: RESULT_SUMMARY,
      ...ids
    }
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
    return config
  }
  // a chat that starts before the bots are known still finds a config, and does nothing with it
  configure({ implementerBotId: '', shepherdBotId: '' })
  return {
    dir,
    configPath,
    traceLog,
    launchEnv: { PATH: [bin, ...SYSTEM_DIRS].join(path.delimiter) },
    configure,
    trace: () =>
      readFileSync(traceLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line): TraceEntry => JSON.parse(line)),
    dispose: () => rmSync(dir, { recursive: true, force: true })
  }
}

type CheckRun = { head_sha: string; status: string; conclusion: string | null; html_url: string }

/** The verdict PR #6's own check runs give its head, worked out here apart from the Shepherd's. */
export function expectedChecksVerdict(pr6Dir: string, headSha: string): 'pass' | 'fail' {
  const runs: { total_count: number; check_runs: CheckRun[] } = JSON.parse(
    readFileSync(path.join(pr6Dir, 'check-runs.json'), 'utf8')
  )
  const passing = ['success', 'skipped', 'neutral']
  return runs.total_count === runs.check_runs.length &&
    runs.check_runs.length > 0 &&
    runs.check_runs.every(
      (run) =>
        run.head_sha === headSha &&
        run.status === 'completed' &&
        passing.includes(run.conclusion ?? '')
    )
    ? 'pass'
    : 'fail'
}

/** PR #6's head as its public metadata names it. */
export function pr6MetadataHead(pr6Dir: string): string | null {
  const pull: unknown = JSON.parse(readFileSync(path.join(pr6Dir, 'pull.json'), 'utf8'))
  const head = typeof pull === 'object' && pull !== null ? Reflect.get(pull, 'head') : null
  const sha = typeof head === 'object' && head !== null ? Reflect.get(head, 'sha') : null
  return typeof sha === 'string' ? sha : null
}
