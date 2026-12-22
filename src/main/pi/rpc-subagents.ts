// The subagents a Pi agent's subagents extension runs: each `Agent` call's roster row, and for one
// left running, the child work that keeps the chat's process alive.

import { z } from 'zod'
import type { AgentChildWorkEvidence } from '../../shared/agent-status-child-work-evidence'
import type {
  NativeChatSubagentBlock,
  NativeChatSubagentState
} from '../../shared/native-chat-types'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { subagentJournalBody } from '../native-chat/agent-session-journal/journal-subagent-item'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcToolEventSchema, type PiRpcToolEvent } from './rpc-protocol'

// Field names as opensec-pi-subagents 0.21.1, the extension Pi-Bolt installs, writes them.
const argsSchema = z.object({
  description: z.string().optional().catch(undefined),
  subagent_type: z.string().optional().catch(undefined)
})
const detailsSchema = z.object({
  details: z.object({
    status: z.string().optional().catch(undefined),
    agentId: z.string().min(1).max(128).optional().catch(undefined),
    description: z.string().min(1).optional().catch(undefined),
    tokens: z.string().optional().catch(undefined)
  })
})
// Its `get_subagent_result` carries no details, only this header over the result.
const readResultSchema = z
  .object({ content: z.tuple([z.object({ text: z.string() })]).rest(z.unknown()) })
  .transform(({ content: [{ text }] }) => {
    const [, agentId, status] = /^Agent: (\S+)\nType: [^\n]*\| Status: (\w+)/.exec(text) ?? []
    // A stopped run still winding down sends its notification later.
    return text.includes('is still winding down') ? {} : { agentId, status }
  })
const noticeSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  totalTokens: z.number().nonnegative().optional().catch(undefined)
})
const notificationSchema = z.object({
  role: z.literal('custom'),
  customType: z.literal('subagent-notification'),
  details: noticeSchema.extend({ others: z.array(z.unknown()).optional().catch(undefined) })
})

type Details = z.infer<typeof detailsSchema>['details']
const ENDINGS = new Map<string, NativeChatSubagentState>([
  ['completed', 'completed'],
  ['steered', 'completed'],
  ['error', 'failed'],
  ['aborted', 'failed'],
  ['stopped', 'stopped']
])

/** The extension preformats a call's tokens, such as "33.8k token". */
function tokenCount(text: string | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)([kM]?) token/.exec(text ?? '')
  if (!match) {
    return undefined
  }
  const scale = match[2] === 'M' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1
  return Math.round(Number(match[1]) * scale)
}

export type PiRpcSubagentDeps = {
  apply: (events: ProviderTimelineEvent[]) => void
  publish: (evidence: AgentChildWorkEvidence[]) => void
  /** A run, named by its `Agent` call, reached its end. */
  settled: (runId: string) => void
}

export class PiRpcSubagents {
  /** Rows of runs still open, by the `Agent` call that started them. */
  private readonly runs = new Map<string, NativeChatSubagentBlock>()
  private readonly background = new Map<string, string>()
  private readonly finished = new Set<string>()
  private published = false

  constructor(private readonly deps: PiRpcSubagentDeps) {}

  hasFinished(runId: string): boolean {
    return this.finished.has(runId)
  }

  tool(frame: JsonlRpcRecord, turn: string | undefined, at: number): void {
    const parsed = piRpcToolEventSchema.safeParse(frame)
    if (!parsed.success) {
      return
    }
    const event = parsed.data
    const result = detailsSchema.safeParse(event.result ?? event.partialResult)
    const details = result.data?.details
    if (event.toolName === 'get_subagent_result') {
      // Reading a result cancels its notification, so the read is the run's end.
      if (event.type === 'tool_execution_end') {
        const read = details ?? readResultSchema.safeParse(event.result).data
        if (read?.agentId && read.status) {
          this.settle(read.agentId, read.status, undefined, at)
        }
      }
    } else if (event.toolName === 'Agent') {
      this.call(event, details, turn, at)
    }
  }

  message(message: unknown, at: number): void {
    const parsed = notificationSchema.safeParse(message)
    if (!parsed.success) {
      return
    }
    const { others = [], ...first } = parsed.data.details
    for (const entry of [first, ...others]) {
      const notice = noticeSchema.safeParse(entry)
      if (notice.success) {
        this.settle(notice.data.id, notice.data.status, notice.data.totalTokens, at)
      }
    }
  }

  /** The child is gone; the lane's session end settles the rows left open. */
  ended(at: number): void {
    this.runs.clear()
    this.background.clear()
    if (this.published) {
      this.published = false
      this.deps.publish([{ type: 'session-ended', observedAt: at }])
    }
  }

  private call(
    event: PiRpcToolEvent,
    details: Details | undefined,
    turn: string | undefined,
    at: number
  ): void {
    const id = event.toolCallId
    const open = this.runs.get(id)
    if (!open && this.finished.has(id)) {
      return
    }
    const args = argsSchema.safeParse(event.args)
    const tokens = tokenCount(details?.tokens)
    let block: NativeChatSubagentBlock = {
      ...(open ?? {
        type: 'subagent',
        id,
        runId: id,
        label: args.data?.description ?? args.data?.subagent_type ?? 'subagent',
        state: 'working',
        startedAt: at,
        groupId: turn ?? id
      }),
      ...(details?.description ? { label: details.description } : {}),
      ...(tokens !== undefined ? { tokens } : {})
    }
    this.runs.set(id, block)
    if (event.type === 'tool_execution_end') {
      if (details?.status === 'background' && details.agentId && !event.isError) {
        block = this.leaveRunning(block, details.agentId, at)
      } else {
        const state = ENDINGS.get(details?.status ?? '') ?? 'completed'
        block = { ...block, state: event.isError ? 'failed' : state, settledAt: at }
        this.finish(id)
      }
    }
    if (!open || JSON.stringify(open) !== JSON.stringify(block)) {
      this.write(block, !open)
    }
  }

  /** The call returned while its run goes on: the row stays working and the process is held. */
  private leaveRunning(
    block: NativeChatSubagentBlock,
    agentId: string,
    at: number
  ): NativeChatSubagentBlock {
    const running = { ...block, background: true as const }
    this.runs.set(block.id, running)
    this.background.set(agentId, block.id)
    this.published = true
    this.deps.publish([
      {
        type: 'live',
        observedAt: at,
        child: {
          handle: { idKind: 'task_id', id: agentId, runId: block.id },
          // Not `agent`: the host would write a second roster row for that kind.
          kind: 'unknown',
          residency: 'background',
          state: 'working',
          description: block.label,
          stoppable: false
        }
      }
    ])
    return running
  }

  private settle(agentId: string, status: string, tokens: number | undefined, at: number): void {
    const id = this.background.get(agentId)
    const run = id === undefined ? undefined : this.runs.get(id)
    const state = ENDINGS.get(status)
    if (id === undefined || !run || !state) {
      return
    }
    this.background.delete(agentId)
    this.write({ ...run, ...(tokens ? { tokens } : {}), state, settledAt: at }, false)
    this.deps.publish([
      { type: 'removed', observedAt: at, handle: { idKind: 'task_id', id: agentId, runId: id } }
    ])
    this.finish(id)
  }

  private finish(id: string): void {
    this.runs.delete(id)
    this.finished.add(id)
    this.deps.settled(id)
  }

  private write(block: NativeChatSubagentBlock, opening: boolean): void {
    this.deps.apply([
      {
        type: opening ? 'item.open' : 'item.update',
        item: `subagent:${block.id}`,
        body: subagentJournalBody(block)
      }
    ])
  }
}
