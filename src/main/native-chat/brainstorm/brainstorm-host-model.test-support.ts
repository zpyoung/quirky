import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi, type Mock } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import {
  parseBrainstormEventTurn,
  type BrainstormAnswer,
  type BrainstormEvent
} from '../../../shared/agent-session-brainstorm/brainstorm-events'
import type {
  AgentJournalBrainstormStateItem,
  AgentJournalBrainstormStepItem
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { StructuredAgentTurnHost } from '../../runtime/orchestration/send-agent-turn'
import type {
  BrainstormJournal,
  BrainstormLaunchRequest,
  StructuredAgentSessionBrainstormsDeps
} from './brainstorm-host-types'
import { StructuredAgentSessionBrainstorms } from './brainstorm-host-model'

export const SESSION = 'claude_chat_one'
export const IDEA = 'CSV export for test results'
export const SLUG = 'csv-export-for-test-results'

export const QUESTIONS = {
  v: 1,
  kind: 'questions',
  stage: 'questions',
  title: 'Export details',
  questions: [
    {
      id: 'columns',
      type: 'single',
      header: 'Columns',
      prompt: 'Which columns?',
      options: [
        { id: 'visible', label: 'Visible columns' },
        { id: 'all', label: 'Every field' }
      ]
    },
    { id: 'filename', type: 'text', prompt: 'Filename?' },
    {
      id: 'empty',
      type: 'single',
      prompt: 'Empty runs?',
      options: [
        { id: 'off', label: 'Disabled' },
        { id: 'on', label: 'Enabled' }
      ]
    }
  ]
}
export const QUESTIONS_ANSWER: BrainstormAnswer = {
  kind: 'questions',
  answers: {
    columns: { selected: ['visible'] },
    filename: { skipped: true },
    empty: { selected: ['off'] }
  }
}
export const APPROACHES = {
  v: 1,
  kind: 'approaches',
  stage: 'approaches',
  title: 'Where it runs',
  approaches: [
    { id: 'client', title: 'Client-side', summary_md: 'In the app', recommended: true },
    { id: 'server', title: 'Server-side', summary_md: 'On the host', recommended: false }
  ]
}
export const EDIT_CARD = {
  v: 1,
  kind: 'edit-card',
  stage: 'questions',
  title: 'Change Columns?',
  decision_id: 'columns',
  from: 'Visible columns',
  to: 'Every field',
  invalidates: [{ label: 'Approach pick', step_id: '0002' }],
  origin: 'chat'
}
export const HAND_OFF = {
  v: 1,
  kind: 'hand-off',
  stage: 'hand-off',
  title: 'Hand off',
  choices: [
    { id: 'worktree', label: 'New worktree', description: 'Start fresh', recommended: true },
    { id: 'here', label: 'Continue here', description: 'Stay', recommended: false }
  ]
}

export type FakeJournal = BrainstormJournal & {
  items: Map<string, { body: AgentJournalItemBody; turnScope: AgentJournalTurnScope }>
  setNewestTurn(turn: { turnId: string; state: string } | null): void
}

function fakeJournal(): FakeJournal {
  const items = new Map<string, { body: AgentJournalItemBody; turnScope: AgentJournalTurnScope }>()
  const sequences = new Map<string, number>()
  let sequence = 0
  let newestTurn: { turnId: string; state: string } | null = null
  return {
    items,
    setNewestTurn: (turn) => {
      newestTurn = turn
    },
    cursor: () => ({ sequence }),
    item: (itemId) => {
      const held = items.get(itemId)
      return held ? { turnScope: held.turnScope } : null
    },
    runningTurn: () => null,
    newestTurn: () => newestTurn,
    visitItems: (visit) => {
      for (const [itemId, held] of items) {
        visit(itemId, sequences.get(itemId) ?? 0, held.body)
      }
    },
    appendItem: async (identity, body, options) => {
      const itemId = agentJournalItemKey(identity)
      sequence += 1
      sequences.set(itemId, sequence)
      items.set(itemId, { body, turnScope: options.turnScope })
    }
  }
}

export type HarnessOptions = {
  refuseSends?: boolean
  agent?: string
  kind?: 'git' | 'folder'
  quirk?: boolean
  mode?: string
  /** The host holds each chat's journal in memory, as the real host does for an open chat. */
  heldJournals?: boolean
}

const cleanups: string[] = []

export async function cleanupHarnesses(): Promise<void> {
  await Promise.all(cleanups.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

type LaunchDouble = (
  request: BrainstormLaunchRequest
) => Promise<{ sessionId: string; worktreeId: string }>

export type Harness = {
  root: string
  workspace: string
  scratch: string
  folder: string
  model: StructuredAgentSessionBrainstorms
  deps: StructuredAgentSessionBrainstormsDeps
  send: Mock
  sent: { sessionId: string; text: string }[]
  agentLaunch: Mock<LaunchDouble>
  permissionModes: { read: Mock; set: Mock }
  hasQuirkSkills: Mock<() => Promise<boolean>>
  restartAgent: Mock
  logger: { warn: Mock; error: Mock }
  journalFor(sessionId: string): FakeJournal
  events(kind?: BrainstormEvent['kind']): BrainstormEvent[]
  stateItem(sessionId?: string): AgentJournalBrainstormStateItem
  stepItem(stepId: string, sessionId?: string): AgentJournalBrainstormStepItem
  begin(): Promise<{ brainstormId: string }>
  post(raw: unknown): Promise<string>
}

export async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'brainstorm-model-'))
  cleanups.push(root)
  const workspace = join(root, 'workspace')
  const scratch = join(root, 'scratch')
  await mkdir(workspace)
  await mkdir(scratch)
  const journals = new Map<string, FakeJournal>()
  const journalFor = (sessionId: string): FakeJournal => {
    const held = journals.get(sessionId) ?? fakeJournal()
    journals.set(sessionId, held)
    return held
  }
  const sent: { sessionId: string; text: string }[] = []
  const send = vi.fn(
    async (
      _caller: unknown,
      message: { envelope: { sessionId: string }; body: { blocks: { text?: string }[] } }
    ) => {
      sent.push({
        sessionId: message.envelope.sessionId,
        text: message.body.blocks[0]?.text ?? ''
      })
      if (options.refuseSends) {
        return {
          ok: false,
          refusal: { code: 'agent_session_not_attached', message: 'not attached' }
        }
      }
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch', sequence: 1 },
        value: {
          clientMessageId: 'sent',
          submission: {
            clientMessageId: 'sent',
            fence: 1,
            payloadFingerprint: 'f'.repeat(64),
            dispatchState: 'accepted',
            providerItemId: 'provider-1',
            reason: null,
            submittedAt: 1,
            resolvedAt: 2
          }
        }
      }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendAgentTurn reads only send and waitForSendSettlement, and the accepted reply never waits.
  const turnHost = { send, waitForSendSettlement: vi.fn() } as unknown as StructuredAgentTurnHost
  const agentLaunch = vi.fn(async (request: BrainstormLaunchRequest) => ({
    sessionId: request.sessionId ?? 'codex_launched',
    worktreeId: 'repo::new-worktree'
  }))
  const permissionModes = {
    read: vi.fn(() => options.mode),
    set: vi.fn(async () => undefined)
  }
  const hasQuirkSkills = vi.fn(async () => options.quirk ?? false)
  const restartAgent = vi.fn(async () => undefined)
  const logger = { warn: vi.fn(), error: vi.fn() }
  let counter = 0
  const agent = options.agent ?? 'claude'
  const deps: StructuredAgentSessionBrainstormsDeps = {
    turnHost,
    callerKey: 'test:brainstorm',
    fence: () => 1,
    agentLaunch,
    journal: async (sessionId) => journalFor(sessionId),
    ...(options.heldJournals ? { heldJournal: (sessionId: string) => journalFor(sessionId) } : {}),
    workspace: async (sessionId) =>
      sessionId === 'unknown_chat'
        ? null
        : {
            path: workspace,
            kind: options.kind ?? 'git',
            agent,
            workspaceId: 'repo::workspace'
          },
    scratchDir: () => scratch,
    permissionModes,
    hasQuirkSkills,
    restartAgent,
    logger,
    now: () => Date.UTC(2026, 10, 30, 12, 0, 0),
    newId: () => {
      counter += 1
      return `${counter.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
    }
  }
  const model = new StructuredAgentSessionBrainstorms(deps)

  function events(kind?: BrainstormEvent['kind']): BrainstormEvent[] {
    return sent.flatMap((each) => {
      const event = parseBrainstormEventTurn(each.text)
      return event && (kind === undefined || event.kind === kind) ? [event] : []
    })
  }
  function stateItem(sessionId = SESSION): AgentJournalBrainstormStateItem {
    const found = [...journalFor(sessionId).items.values()].find(
      (held) => held.body.kind === 'brainstorm-state'
    )
    if (found?.body.kind !== 'brainstorm-state') {
      throw new Error('no brainstorm-state item')
    }
    return found.body
  }
  function stepItem(stepId: string, sessionId = SESSION): AgentJournalBrainstormStepItem {
    const found = [...journalFor(sessionId).items.values()].find(
      (held) => held.body.kind === 'brainstorm-step' && held.body.stepId === stepId
    )
    if (found?.body.kind !== 'brainstorm-step') {
      throw new Error(`no brainstorm-step item ${stepId}`)
    }
    return found.body
  }
  async function begin(): Promise<{ brainstormId: string }> {
    const started = await model.start(SESSION, { idea: IDEA, instructions: 'Ask about mobile.' })
    if (!started.ok) {
      throw new Error(`start refused: ${started.reason}`)
    }
    await model.idle()
    return { brainstormId: started.brainstormId }
  }
  async function post(raw: unknown): Promise<string> {
    const posted = await model.postStep(SESSION, raw)
    if (!posted.ok) {
      throw new Error(`step refused: ${posted.reason}`)
    }
    return posted.stepId
  }
  return {
    root,
    workspace,
    scratch,
    model,
    deps,
    send,
    sent,
    agentLaunch,
    permissionModes,
    hasQuirkSkills,
    restartAgent,
    logger,
    journalFor,
    events,
    stateItem,
    stepItem,
    begin,
    post,
    folder: join(workspace, '.quirky', 'brainstorms', SLUG)
  }
}

export function failureRow(kind: string, resetsAt?: number): AgentJournalItemBody {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a status row's sentence is branded by the words builder, which a row built here does not need.
  return {
    kind: 'status',
    text: 'The agent stopped',
    failure: { kind, ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } }) }
  } as unknown as AgentJournalItemBody
}

export async function appendRow(journal: FakeJournal, id: string, body: AgentJournalItemBody) {
  await journal.appendItem({ provider: 'quirky', clientMessageId: id }, body, {
    fence: 1,
    turnScope: { kind: 'thread' }
  })
}
