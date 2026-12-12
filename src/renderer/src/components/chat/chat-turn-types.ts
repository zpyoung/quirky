import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import type { NativeChatTaskSighting } from '../../../../shared/native-chat-task-roster'
import type { ActivityEntry } from '../../../../shared/fork-workstreams/workstream-types'
import type { AvatarLogEntry, AvatarRule, InboxItem } from '../../../../shared/avatar/avatar-types'

export type RenderItemOf<K extends AgentJournalItemBody['kind']> = AgentJournalRenderItem & {
  body: Extract<AgentJournalItemBody, { kind: K }>
}

export type ChatTurnEnd = {
  state: 'done' | 'stopped' | 'failed' | 'interrupted'
  durationMs?: number
  /** The host's clock when the turn was seen to end; absent when the end was not verified. */
  completedAt?: number
}

export type ChatBlock =
  | {
      type: 'prose'
      itemId: string
      /** Which of the item's text blocks this is; each block draws as its own bubble. */
      part: number
      text: string
      streaming: boolean
      /** Host clock when the reply item was first seen. */
      observedAt: number
    }
  | {
      type: 'reasoning'
      itemId: string
      text: string
      streaming: boolean
      durationMs?: number
      observedAt: number
      completedAt?: number
    }
  | {
      type: 'activity'
      calls: RenderItemOf<'tool-call'>[]
      /** A call revised by a later journal item: the first item's id, by the newest item's id. */
      firstItemIds?: Map<string, string>
      /** Each call's identity across turns (`nativeChatToolCallKey`), by its step's item id
       *  (`chatCallStepItemId`), which a test result names to fold into that call's step. */
      callKeys: Map<string, string>
    }
  | { type: 'file-change'; item: RenderItemOf<'diff'> }
  | {
      type: 'test-result'
      item: RenderItemOf<'test-result'>
      /** The call this result was derived from, as `nativeChatToolCallKey` names it across turns. */
      callKey: string
    }
  | { type: 'ask'; item: RenderItemOf<'approval'> | RenderItemOf<'question'> }
  | { type: 'changes'; item: RenderItemOf<'turn-changes'> }
  | { type: 'plan'; item: RenderItemOf<'plan'> }
  | { type: 'visual'; item: RenderItemOf<'visual'> }
  | { type: 'brainstorm-step'; item: RenderItemOf<'brainstorm-step'> }
  | {
      type: 'agents'
      /** The subagents this card lists, first seen in this turn. */
      agentIds: string[]
      /** Every journal report of the tasks this card lists, subagents and background tasks
       *  alike, in journal order, wherever a later report sat. */
      tasks: NativeChatTaskSighting[]
    }
  | { type: 'mode'; item: RenderItemOf<'mode'> }
  | { type: 'fork'; item: RenderItemOf<'fork'> }
  | { type: 'switch'; item: RenderItemOf<'switch'> }
  | { type: 'skill-use'; item: RenderItemOf<'skill-use'> }
  | { type: 'mention'; item: RenderItemOf<'mention'> }
  | {
      type: 'peer-card'
      item: RenderItemOf<'peer-card'>
      /** The last card of an owner's consult that a failed peer paused before its lead turn. */
      continueToLead: boolean
    }
  | {
      type: 'debate-round'
      item: RenderItemOf<'debate-round'>
      /** The debate's newest round, the one its controls act on. */
      latest: boolean
    }
  | { type: 'open-point'; item: RenderItemOf<'open-point'> }
  | { type: 'status'; item: RenderItemOf<'status'> | RenderItemOf<'message'> }
  | { type: 'error'; item: RenderItemOf<'status'> }
  | { type: 'workstream-activity'; entry: ActivityEntry }
  | { type: 'workstream-decision-batch'; workstreamId: string; batchId: string }
  | { type: 'workstream-settled-for-you'; workstreamId: string; decisionId: string }
  | { type: 'avatar-day'; dayStart: number; recap: AvatarDayRecap }
  | { type: 'avatar-action'; entry: AvatarLogEntry }
  | { type: 'avatar-batch'; batchId: string; at: number; itemIds: string[]; items: InboxItem[] }
  | { type: 'avatar-settled'; entry: AvatarLogEntry; reopened: boolean }
  | { type: 'avatar-refreshed'; itemId: string; at: number }
  | { type: 'avatar-rule-suggestion'; rule: AvatarRule }
  | { type: 'avatar-rule-confirm'; rule: AvatarRule }

/** What the avatar's log holds between the previous turn and the first turn of a new local day. */
export type AvatarDayRecap = {
  /** Start of the window the counts cover, or null when it reaches back to the first entry. */
  since: number | null
  actions: number
  passed: number
  settled: number
  refused: number
  youActed: number
}

export type ChatTurn = {
  key: string
  at: number
  /** When the turn began: the record's start, else the send, else its first row. */
  startedAt: number
  user: AgentJournalRenderItem | null
  blocks: ChatBlock[]
  end: ChatTurnEnd | null
  /** The harness that made this turn. */
  agent: string
  /** A later switch moved the chat off the harness that made this turn. */
  beforeSwitch: boolean
  /** The chat has changed harness at least once, so each turn says which one made it. */
  switched: boolean
  /** How many turns follow this one; what a rewind to it would remove. */
  laterTurns: number
  /** The host's record says the turn is still running, which `end: null` alone cannot tell from
   *  a turn with no record. */
  recordRunning: boolean
  /** The host's turn id from the turn's record, or null when the turn has no record. */
  turnId: string | null
}
