// A chat's check plan on a real workspace and the real journal database. Only what would reach
// another machine is given by the test: CI's answer and the approved requirements.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { vi } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import type { PRCheckDetail } from '../../../shared/github/check-types'
import { chatReviewLink } from '../../../shared/native-chat-review'
import {
  isOpenVerificationItem,
  type VerificationChecklist
} from '../../../shared/verification-checklist'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { ApprovedRequirements } from './check-plan-inputs'
import { CheckPlanRecords } from './check-plan-records'
import { CheckPlanService } from './check-plan-service'
import type { GitHubReview } from './ci-check-evidence'

export const CHAT = 'chat-1'
export const LOGGER: StructuredAgentSessionLogger = { warn: () => {}, error: () => {} }

export const POLICY = `checks:
  - id: unit
    title: Unit tests
    kind: tests
    paths: ['src/**']
    run: pnpm unit {files}
    config: ['unit.config.json']
    busyExit: 75
  - id: ui
    title: Rendered UI
    kind: ui
    paths: ['src/**']
    ci: ['ui *']
  - id: speed
    title: Benchmarks
    kind: performance
    paths: ['src/**']
    skip: Measured in the nightly workflow.
  - id: migration
    title: Upgrade from the last schema
    kind: migration
    paths: ['migrations/**']
    run: pnpm migrate
`

export function review(): GitHubReview {
  const link = chatReviewLink('https://github.com/acme/app/pull/7')
  if (link?.provider !== 'github') {
    throw new Error('not a GitHub link')
  }
  return link
}

export function ciCheck(name: string, more: Partial<PRCheckDetail> = {}): PRCheckDetail {
  return {
    name,
    status: 'completed',
    conclusion: 'success',
    url: `https://github.com/acme/app/actions/runs/1`,
    startedAt: '2026-12-24T11:00:00.000Z',
    ...more
  }
}

const temps: string[] = []

function temp(): string {
  const path = mkdtempSync(join(tmpdir(), 'quirky-check-plan-'))
  temps.push(path)
  return path
}

export function removeCheckPlanChats(): void {
  for (const path of temps.splice(0)) {
    closeTestJournalHostDatabase(path)
    rmSync(path, { recursive: true, force: true })
  }
}

export function openCheckPlanChat(
  kind: 'git' | 'folder',
  files: Record<string, string> = { 'quirky.yaml': POLICY, 'src/retry.ts': 'start\n' }
) {
  const directory = temp()
  const state = temp()
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), content)
  }
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
  const commit = (): string => {
    git('add', '--all')
    git('commit', '--quiet', '--message', 'change')
    return git('rev-parse', 'HEAD')
  }
  for (const [path, content] of Object.entries(files)) {
    write(path, content)
  }
  if (kind === 'git') {
    git('init', '--quiet')
    git('config', 'user.name', 'Quirky Test')
    git('config', 'user.email', 'quirky@example.test')
    commit()
  }

  const world: {
    now: number
    /** Null while the source of approved requirements can't answer. */
    requirements: ApprovedRequirements | null
    ci: PRCheckDetail[]
  } = { now: Date.parse('2026-12-24T10:00:00.000Z'), requirements: null, ci: [] }
  const start = () => {
    const records = new CheckPlanRecords(() => openTestJournalHostDatabase(state))
    const service = new CheckPlanService({
      records,
      directory: async () => directory,
      member: () => ({ key: 'workspace:one', host: 'local' }),
      readCi: async () => world.ci,
      requirements: async () => world.requirements,
      logger: LOGGER,
      now: () => (world.now += 1)
    })
    return { records, service }
  }
  let host = start()
  let runs = 0

  const checklist = async (): Promise<VerificationChecklist> => {
    const judged = await host.service.judge(CHAT)
    if (!judged) {
      throw new Error('this chat has nothing to check')
    }
    return judged.checklist
  }
  /** Starts `command` and waits until Quirky has read the files it runs on. */
  const startRun = async (command: string, mayHaveMoved = false) => {
    runs += 1
    const itemId = `run-${runs}`
    host.service.runStarted(CHAT, { itemId, command, mayHaveMoved: () => mayHaveMoved })
    await vi.waitFor(() => {
      const seen = host.records.results(CHAT).some(({ id }) => id.startsWith(`${itemId}#`))
      if (!seen) {
        throw new Error(`${command} isn't recorded yet`)
      }
    }, 10_000)
    return (end: Partial<AgentJournalToolCallItem> = {}): Promise<boolean> =>
      host.service.runEnded(CHAT, itemId, {
        kind: 'tool-call',
        name: 'bash',
        input: { command },
        state: 'completed',
        ...end
      })
  }
  return {
    directory,
    world,
    write,
    commit,
    get service() {
      return host.service
    },
    get records() {
      return host.records
    },
    begin: () => host.service.begin(CHAT, () => true),
    /** What a restarted host knows: only what the last one stored. */
    restart: () => {
      closeTestJournalHostDatabase(state)
      host = start()
    },
    startRun,
    run: async (command: string, end?: Partial<AgentJournalToolCallItem>) =>
      (await startRun(command))(end),
    checklist,
    /** Each item's status, with the reason where there is one. */
    items: async (): Promise<Record<string, string>> =>
      Object.fromEntries(
        (await checklist()).items.map(({ id, status, reason }) => [
          id,
          reason === null ? status : `${status}: ${reason}`
        ])
      ),
    openIds: async (): Promise<string[]> =>
      (await checklist()).items.filter(isOpenVerificationItem).map(({ id }) => id)
  }
}
