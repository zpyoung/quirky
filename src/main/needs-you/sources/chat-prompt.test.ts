import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type { StructuredPromptSnapshot } from '../../native-chat/agent-session-wire/structured-agent-session-turn-completion-feed'
import { ChatPromptSource } from './chat-prompt'
import { setWorkspaceLabelReader } from './item-origin'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const SCOPE = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'repo-1::/work/picker',
  workspaceKind: 'git-worktree'
} as const

const PENDING = {
  state: 'pending' as const,
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}

const APPROVAL: AgentJournalItemBody = {
  kind: 'approval',
  title: 'Run pnpm build',
  detail: 'pnpm build',
  description: 'Builds the app before the tests.',
  options: [
    { id: 'allow-once', label: 'Allow once', intent: 'allow_once' },
    { id: 'allowForSession', label: 'Allow for this session' },
    { id: 'deny', label: 'Deny', intent: 'reject_once' }
  ],
  resolution: PENDING
}

const QUESTION_TEXT = 'Which database should the billing service use?'

const QUESTION: AgentJournalItemBody = {
  kind: 'question',
  question: QUESTION_TEXT,
  options: [
    { id: 'pg', label: 'Postgres' },
    { id: 'sqlite', label: 'SQLite' }
  ],
  resolution: PENDING
}

const PROSE_QUESTION: AgentJournalItemBody = {
  kind: 'question',
  question: 'What should the migration be called?',
  options: [],
  resolution: PENDING
}

const WORKFLOW_STEP: AgentJournalItemBody = {
  kind: 'plugin-workflow',
  version: 1,
  provider: 'codex',
  sessionId: 's1',
  pluginKey: 'lab.check-in',
  workflowId: 'pulse',
  instanceId: 'i1',
  revision: 1,
  payload: null,
  attention: 'Check in'
}

function snapshot(
  prompts: [string, AgentJournalItemBody][],
  closed?: true
): StructuredPromptSnapshot {
  return {
    scope: SCOPE,
    sessionId: 'session-1',
    epoch: 'journal-1',
    prompts: prompts.map(([promptId, body]) => ({ promptId, revision: 1, body })),
    ...(closed ? { closed } : {})
  }
}

function setup() {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const source = new ChatPromptSource({
    ledger: () => ledger,
    readAgent: () => 'claude',
    now: () => 9_000
  })
  const open = () => ledger.snapshot().filter((item) => item.kind === 'chat-prompt')
  const ended = () => ledger.recent(9_000).filter((item) => item.kind === 'chat-prompt')
  return { source, ledger, open, ended, dispose }
}

describe('ChatPromptSource', () => {
  afterEach(() => {
    setWorkspaceLabelReader(null)
  })

  it('records an approval with its options as allow or deny, and the command it asks about', () => {
    const { source, open, dispose } = setup()

    source.reconcile(snapshot([['approval-1', APPROVAL]]))

    expect(open()).toEqual([
      expect.objectContaining({
        holdKey: 'chat:session-1:approval-1',
        title: 'Run pnpm build',
        command: 'pnpm build',
        answerShape: 'allow-deny',
        answerOptions: [
          { id: 'allow-once', label: 'Allow once' },
          { id: 'deny', label: 'Deny' }
        ],
        origin: expect.objectContaining({ agentLabel: 'Claude', worktreeId: SCOPE.workspaceId })
      })
    ])
    dispose()
  })

  it('answers a question with options in the row, and a prose question in the chat', () => {
    const { source, open, dispose } = setup()

    source.reconcile(
      snapshot([
        ['question-1', QUESTION],
        ['question-2', PROSE_QUESTION]
      ])
    )

    const [withOptions, prose] = open()
    expect(withOptions).toMatchObject({ answerShape: 'options', title: QUESTION_TEXT })
    expect(prose).toMatchObject({ answerShape: 'none' })
    expect(prose?.answerOptions).toBeUndefined()
    dispose()
  })

  it('counts a workflow step as blocking with no answer controls', () => {
    const { source, open, dispose } = setup()

    source.reconcile(snapshot([['step-1', WORKFLOW_STEP]]))

    expect(open()[0]).toMatchObject({ group: 'blocking', counted: true, answerShape: 'none' })
    dispose()
  })

  it('records a prompt once however often its session reports it', () => {
    const { source, open, dispose } = setup()
    source.reconcile(snapshot([['approval-1', APPROVAL]]))
    source.reconcile(snapshot([['approval-1', APPROVAL]]))
    expect(open()).toHaveLength(1)
    dispose()
  })

  it('withdraws the old item when a revision changes, and cannot close its replacement by id', () => {
    const { source, ledger, open, ended, dispose } = setup()
    const before = snapshot([['approval-1', APPROVAL]])
    source.reconcile(before)
    const original = open()[0]!
    source.reconcile({
      ...before,
      prompts: [{ ...before.prompts[0]!, revision: 2 }]
    })
    ledger.resolveItem(original.id)

    expect(open()[0]?.id).not.toBe(original.id)
    expect(open()[0]?.source.chatPrompt).toEqual({ epoch: 'journal-1', revision: 2 })
    expect(ended()[0]).toMatchObject({
      id: original.id,
      resolution: { by: 'source', reason: 'withdrawn' }
    })
    dispose()
  })

  it('ends a prompt that left the waiting set as answered in the chat', () => {
    const { source, open, ended, dispose } = setup()
    source.reconcile(
      snapshot([
        ['approval-1', APPROVAL],
        ['question-1', QUESTION]
      ])
    )

    source.reconcile(snapshot([['question-1', QUESTION]]))

    expect(open().map((item) => item.holdKey)).toEqual(['chat:session-1:question-1'])
    expect(ended()[0]?.resolution).toEqual({
      by: 'you',
      surface: 'chat',
      reason: 'answered',
      at: 9_000
    })
    dispose()
  })

  it('ends every prompt as withdrawn when the host lets the session go', () => {
    const { source, open, ended, dispose } = setup()
    source.reconcile(snapshot([['approval-1', APPROVAL]]))

    source.reconcile(snapshot([], true))

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({ by: 'source', reason: 'withdrawn', at: 9_000 })
    dispose()
  })

  it("leaves another session's prompts alone", () => {
    const { source, open, dispose } = setup()
    source.reconcile(snapshot([['approval-1', APPROVAL]]))

    source.reconcile({ ...snapshot([]), sessionId: 'session-2' })

    expect(open()).toHaveLength(1)
    dispose()
  })
})
