import {
  nativeChatSubagentPreview,
  type NativeChatSubagentDetails
} from '../../../../shared/native-chat-subagent-details'
import { normalizeSubagentState } from '../../../../shared/native-chat-subagent-summary'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../../shared/native-chat-types'
import type { StructuredAgentSubagentRoster } from '../../../../shared/structured-agent-session-subagent-roster'
import type { ChatViewSubagent } from '../../../../packages/plugin-sdk/chat-view'

const VIEW_STATES: Record<NativeChatSubagentState, ChatViewSubagent['state']> = {
  working: 'running',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
  unverifiable: 'unknown'
}

const ROSTER_STATES: Record<ChatViewSubagent['state'], NativeChatSubagentState> = {
  running: 'working',
  idle: 'idle',
  done: 'completed',
  failed: 'failed',
  stopped: 'stopped',
  unknown: 'unverifiable'
}

/** Every subagent the chat knows: the roster's, then those only its own rows name. */
export function chatViewSubagents(
  roster: StructuredAgentSubagentRoster,
  details: ReadonlyMap<string, NativeChatSubagentDetails>
): ChatViewSubagent[] {
  const entries: NativeChatSubagentEntry[] = [...roster.values()].map((row) => row.entry)
  for (const [id, detail] of details) {
    if (detail.entry && !roster.has(id)) {
      entries.push(detail.entry)
    }
  }
  return entries.map((entry) => {
    const { tool, reply } = nativeChatSubagentPreview(entry, details.get(entry.id))
    const summary = tool ?? reply
    return {
      id: entry.id,
      name: entry.label,
      state: VIEW_STATES[normalizeSubagentState(entry.state)],
      ...(summary ? { summary } : {}),
      ...(entry.tokens === undefined ? {} : { tokens: entry.tokens }),
      ...(entry.runId === undefined ? {} : { runId: entry.runId })
    }
  })
}

/** The listed subagents as the dock reads them, keeping what the chat's own roster holds of each. */
export function chatViewSubagentRoster(
  subagents: readonly ChatViewSubagent[],
  roster: StructuredAgentSubagentRoster
): StructuredAgentSubagentRoster {
  return new Map(
    subagents.map((subagent) => {
      const held = roster.get(subagent.id)
      return [
        subagent.id,
        {
          rosterItemId: held?.rosterItemId ?? subagent.id,
          rosterPosition: held?.rosterPosition ?? { sequence: 0, index: 0 },
          rosterRevision: held?.rosterRevision ?? 0,
          entry: {
            ...held?.entry,
            id: subagent.id,
            label: subagent.name,
            state: ROSTER_STATES[subagent.state] ?? 'unverifiable',
            ...(subagent.tokens === undefined ? {} : { tokens: subagent.tokens }),
            ...(subagent.runId === undefined ? {} : { runId: subagent.runId })
          }
        }
      ]
    })
  )
}
