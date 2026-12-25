// The four conformance stories as each agent's journal records them. Synthetic: no row comes from
// a real chat. `journal-conformance.test.ts` compares the tool rows with what the writers produce.

import { agentJournalItemKey } from '../agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalRenderItem,
  type AgentJournalToolCallItem,
  type AgentJournalTurnLifecycle
} from '../agent-session-journal-types'
import type { NativeChatSubagentBlock } from '../native-chat-types'
import type { ConformanceScenario } from './adapter-conformance'
import type { JournalTrajectoryAgent } from './journal-trajectory-types'

export const FIXTURE_CHAT = 'chat-7c21'
const PROVIDER_SESSION = 'provider-session-5e90'
const STARTED_AT = Date.UTC(2026, 11, 24, 10)

/** Every private thing the fixtures hold. */
export const FIXTURE_PRIVATE_TEXT = [
  'Rename the billing helper before the demo',
  '/Users/sam/work/billing',
  'src/billing/rename.ts',
  'pnpm test --filter billing',
  'canary-value-in-output',
  'Review the rename'
] as const
const [PROMPT, FOLDER, FILE, COMMAND, OUTPUT, CHILD_TASK] = FIXTURE_PRIVATE_TEXT

const quirky = (clientMessageId: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId
})

const payload = (head: string) => ({
  head,
  byteLength: head.length,
  digest: '0'.repeat(64),
  truncated: false
})

/** One chat's journal, written the way its host writes it. */
export class FixtureJournal {
  private readonly rows = new Map<string, AgentJournalRenderItem>()
  private sequence = 1

  constructor(readonly agent: JournalTrajectoryAgent) {}

  /** The rows as they are now, in journal order. */
  get items(): AgentJournalRenderItem[] {
    return [...this.rows.values()]
  }

  write(
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    fields: Pick<AgentJournalRenderItem, 'agentId' | 'turnScope'> = {}
  ): string {
    const itemId = agentJournalItemKey(identity)
    const held = this.rows.get(itemId)
    this.sequence += 1
    this.rows.set(itemId, {
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      ...held,
      ...fields,
      itemId,
      revision: (held?.revision ?? 0) + 1,
      body,
      sequence: held?.sequence ?? this.sequence,
      observedAt: held?.observedAt ?? STARTED_AT + this.sequence * 1_000
    })
    return itemId
  }

  turn(turnId: string, lifecycle: Omit<AgentJournalTurnLifecycle, 'turnId'>): string {
    return this.write(
      {
        provider: 'legacy',
        agent: this.agent,
        sessionId: FIXTURE_CHAT,
        recordId: `turn-lifecycle:${turnId}`
      },
      { kind: 'turn', turnId, ...lifecycle }
    )
  }

  prompt(id: string, turnItemId: string): void {
    this.write(
      quirky(id),
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `${PROMPT} in ${FOLDER}` }] },
      { turnScope: { kind: 'turn', turnItemId } }
    )
  }

  tool(
    callId: string,
    turnItemId: string,
    call: Omit<AgentJournalToolCallItem, 'kind' | 'callId'>,
    agentId?: string
  ): string {
    const key =
      this.agent === 'codex'
        ? `codex-item:${PROVIDER_SESSION}:${callId}`
        : `claude-tool:${PROVIDER_SESSION}:${callId}`
    return this.write(
      quirky(key),
      { kind: 'tool-call', callId, ...call },
      { turnScope: { kind: 'turn', turnItemId }, ...(agentId === undefined ? {} : { agentId }) }
    )
  }

  command(
    callId: string,
    turnItemId: string,
    end: 'running' | 'success' | 'failure' | 'interrupted'
  ): string {
    const isCodex = this.agent === 'codex'
    const input = isCodex ? { command: COMMAND, cwd: FOLDER } : { command: COMMAND }
    const name = isCodex ? 'shell' : 'Bash'
    if (end === 'running') {
      return this.tool(callId, turnItemId, { name, input, state: 'running' })
    }
    if (end === 'interrupted') {
      return this.tool(callId, turnItemId, {
        name,
        input,
        state: 'failed',
        endedAs: 'interrupted'
      })
    }
    return this.tool(callId, turnItemId, {
      name,
      input,
      state: end === 'success' ? 'completed' : 'failed',
      ...(isCodex ? { exitCode: end === 'success' ? 0 : 1, durationMs: 1_250 } : {}),
      output: payload(OUTPUT)
    })
  }

  child(
    id: string,
    state: NativeChatSubagentBlock['state'],
    turnItemId: string,
    fields: Partial<Pick<NativeChatSubagentBlock, 'run' | 'parentId'>> = {}
  ): string {
    const block: NativeChatSubagentBlock = {
      type: 'subagent',
      id,
      label: CHILD_TASK,
      state,
      groupId: turnItemId,
      run: 'run-1',
      ...fields
    }
    return this.write(
      quirky(`subagent:${id}`),
      { kind: 'message', role: 'system', blocks: [{ type: 'text', text: CHILD_TASK }, block] },
      { turnScope: { kind: 'turn', turnItemId } }
    )
  }
}

function openTurn(journal: FixtureJournal, turnId: string): string {
  const turnItemId = journal.turn(turnId, { state: 'running', startedAt: STARTED_AT })
  journal.prompt(`prompt-${turnId}`, turnItemId)
  return turnItemId
}

/** Claude's journal keeps the last response's tokens until a context report replaces them. */
function contextUsage(agent: JournalTrajectoryAgent): AgentJournalTurnLifecycle['contextUsage'] {
  return agent === 'claude'
    ? {
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 12,
            cacheCreationInputTokens: 300,
            cacheReadInputTokens: 9_000,
            outputTokens: 4
          },
          capturedAt: STARTED_AT
        }
      }
    : {
        used: {
          kind: 'report',
          model: 'unknown',
          usedTokens: 9_312,
          windowTokens: 258_400,
          percentage: 4,
          categories: [],
          capturedAt: STARTED_AT
        }
      }
}

function success(agent: JournalTrajectoryAgent): AgentJournalRenderItem[][] {
  const journal = new FixtureJournal(agent)
  const turn = openTurn(journal, 'turn-1')
  journal.command('call-1', turn, 'running')
  journal.child('child-1', 'working', turn)
  const early = journal.items
  journal.command('call-1', turn, 'success')
  journal.command('call-2', turn, 'success')
  if (agent === 'claude') {
    // Claude edits and starts children through tools. Codex has rows of their own for both.
    const input = { file_path: FILE, old_string: OUTPUT, new_string: '' }
    const end = { state: 'completed', output: payload(OUTPUT) } as const
    journal.tool('call-3', turn, { name: 'Edit', input, ...end })
    journal.tool('call-4', turn, { name: 'Agent', input: { prompt: CHILD_TASK }, ...end })
  }
  journal.child('child-1', 'completed', turn)
  journal.write(
    quirky('turn-changes:turn-1'),
    {
      kind: 'turn-changes',
      turnId: 'turn-1',
      source: 'git-tree',
      fromTree: 'a'.repeat(40),
      toTree: 'b'.repeat(40),
      files: [{ path: FILE, status: 'modified', added: 4, removed: 2 }]
    },
    { turnScope: { kind: 'turn', turnItemId: turn } }
  )
  journal.turn('turn-1', {
    state: 'completed',
    outcome: 'success',
    contextUsage: contextUsage(agent)
  })
  return [early, journal.items, journal.items]
}

function repeatedFailure(agent: JournalTrajectoryAgent): AgentJournalRenderItem[][] {
  const journal = new FixtureJournal(agent)
  const turn = openTurn(journal, 'turn-1')
  for (const call of ['call-1', 'call-2', 'call-3']) {
    journal.command(call, turn, 'failure')
  }
  journal.turn('turn-1', { state: 'completed', outcome: 'failure' })
  return [journal.items]
}

function interruption(agent: JournalTrajectoryAgent): AgentJournalRenderItem[][] {
  const journal = new FixtureJournal(agent)
  const turn = openTurn(journal, 'turn-1')
  journal.command('call-1', turn, 'success')
  journal.command('call-2', turn, 'running')
  const early = journal.items
  journal.command('call-2', turn, 'interrupted')
  journal.turn('turn-1', { state: 'interrupted', outcome: 'cancellation' })
  return [early, journal.items]
}

function recovery(agent: JournalTrajectoryAgent): AgentJournalRenderItem[][] {
  const journal = new FixtureJournal(agent)
  const first = openTurn(journal, 'turn-1')
  journal.command('call-1', first, 'interrupted')
  journal.turn('turn-1', { state: 'interrupted' })
  const early = journal.items
  const second = openTurn(journal, 'turn-2')
  journal.command('call-2', second, 'success')
  journal.turn('turn-2', { state: 'completed', outcome: 'success' })
  return [early, journal.items]
}

const STORIES: Record<
  ConformanceScenario['name'],
  (agent: JournalTrajectoryAgent) => AgentJournalRenderItem[][]
> = {
  success,
  'repeated-failure': repeatedFailure,
  interruption,
  recovery
}

/** The whole journal at each time the story's reader looks at it. */
export function journalConformanceReads(
  agent: JournalTrajectoryAgent,
  scenario: ConformanceScenario['name']
): AgentJournalRenderItem[][] {
  return STORIES[scenario](agent)
}
