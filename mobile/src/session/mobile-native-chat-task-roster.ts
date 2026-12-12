// Where the phone draws each task card, from the roster desktop also reads: the card sits on the
// first row of its turn that names one of its tasks, and every other row's roster blocks and task
// sentences draw nowhere, so a task shows once.

import {
  agentJournalItemSubagentId,
  isRootAgentJournalItem
} from '../../../src/shared/agent-session-journal-producer'
import type { AgentSessionBackgroundTask } from '../../../src/shared/agent-session-wire'
import { claimBackgroundTaskTwins } from '../../../src/shared/native-chat-background-task-row'
import { withoutSubagentGroupTwins } from '../../../src/shared/native-chat-subagent-summary'
import {
  buildNativeChatTaskRoster,
  nativeChatBackgroundTaskReport,
  NO_NATIVE_CHAT_TASK_ROSTER,
  nativeChatTaskSightings,
  nativeChatTaskStrip,
  type NativeChatTaskCard,
  type NativeChatTaskPrompt,
  type NativeChatTaskReport,
  type NativeChatTaskRoster,
  type NativeChatTaskStrip
} from '../../../src/shared/native-chat-task-roster'
import {
  nativeChatCallTurnReader,
  nativeChatTaskSpawnCallKeys,
  nativeChatToolCallKey
} from '../../../src/shared/native-chat-tool-call-revisions'
import {
  isBackgroundTaskBlock,
  isSubagentBlock,
  isSubagentGroupBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../src/shared/native-chat-types'

/** The background tasks the host holds now, live and just settled, as roster reports. */
export function mobileNativeChatLiveTaskReports(
  view: {
    tasks: readonly AgentSessionBackgroundTask[]
    settledTasks: readonly AgentSessionBackgroundTask[]
  } | null
): NativeChatTaskReport[] {
  if (!view) {
    return []
  }
  return [...view.settledTasks, ...view.tasks].map(nativeChatBackgroundTaskReport)
}

/** Desktop parity: `useChatWorkRunProducerLabel`. The name a work run's head gives the subagent
 *  whose work it is, its task row's label or a generic one; undefined for the session's own
 *  agent. A run never crosses producers, so its first row names the run's. */
export function mobileNativeChatRunProducerLabel(
  roster: NativeChatTaskRoster,
  run: readonly NativeChatMessage[] | undefined
): string | undefined {
  const id = agentJournalItemSubagentId(run?.[0])
  return id === null ? undefined : (roster.tasks.get(id)?.label ?? 'Subagent')
}

/** Rows less the calls a task card stands for: the call that spawned a subagent or a background
 *  task, and its result, draw only as that task's row on its card, as on desktop. `named` is every
 *  row that may name a task, including rows the transcript does not draw itself, in transcript
 *  order. A call is matched within its producer and turn (`nativeChatToolCallKey`); `statedTurns`
 *  is each row's stated turn by id. */
export function mobileNativeChatWithoutTaskSpawnCalls(
  messages: readonly NativeChatMessage[],
  named: readonly NativeChatMessage[] = messages,
  statedTurns?: ReadonlyMap<string, string> | null
): readonly NativeChatMessage[] {
  const turnOf = nativeChatCallTurnReader()
  const turns = new Map<string, string>()
  const spawnCalls = new Set<string>()
  for (const message of named) {
    const turn = turnOf(
      message.id,
      message.role === 'user' && isRootAgentJournalItem(message),
      statedTurns?.get(message.id)
    )
    turns.set(message.id, turn)
    for (const key of nativeChatTaskSpawnCallKeys(
      message.blocks,
      agentJournalItemSubagentId(message),
      turn
    )) {
      spawnCalls.add(key)
    }
  }
  if (spawnCalls.size === 0) {
    return messages
  }
  return messages.flatMap((message) => {
    const producer = agentJournalItemSubagentId(message)
    const turn = turns.get(message.id) ?? ''
    const blocks = message.blocks.filter(
      (block) =>
        !(
          (block.type === 'tool-call' || block.type === 'tool-result') &&
          block.callId !== undefined &&
          spawnCalls.has(nativeChatToolCallKey(producer, turn, block.callId))
        )
    )
    if (blocks.length === message.blocks.length) {
      return [message]
    }
    return blocks.length === 0 ? [] : [{ ...message, blocks }]
  })
}

function isTaskBlock(block: NativeChatBlock): boolean {
  return isSubagentGroupBlock(block) || isSubagentBlock(block) || isBackgroundTaskBlock(block)
}

/** A row's blocks less its task blocks and the sentences frozen beside them, which a card says. */
export function mobileNativeChatBlocksBesideTasks(
  blocks: readonly NativeChatBlock[]
): NativeChatBlock[] {
  const { twinTextIndexes } = claimBackgroundTaskTwins(blocks)
  // a roster's sentence is known by the roster beside it, so drop sentences before rosters
  return withoutSubagentGroupTwins(blocks.filter((_, index) => !twinTextIndexes.has(index))).filter(
    (block) => !isTaskBlock(block)
  )
}

export type MobileNativeChatTaskPlacement = {
  roster: NativeChatTaskRoster
  /** The card each anchor row draws, by row id. */
  cards: ReadonlyMap<string, NativeChatTaskCard>
  /** Rows that name a task: their roster blocks draw only through a card. */
  taskRows: ReadonlySet<string>
  /** Task rows with no card and nothing else to draw. */
  hidden: ReadonlySet<string>
}

export const NO_MOBILE_NATIVE_CHAT_TASK_PLACEMENT: MobileNativeChatTaskPlacement = {
  roster: NO_NATIVE_CHAT_TASK_ROSTER,
  cards: new Map(),
  taskRows: new Set(),
  hidden: new Set()
}

/** The roster over the drawn rows, each card's anchor row, and the task rows that draw nothing. */
export function mobileNativeChatTaskPlacement({
  rows,
  turnKeys,
  live = [],
  prompts = []
}: {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  live?: readonly NativeChatTaskReport[] | undefined
  prompts?: readonly NativeChatTaskPrompt[] | undefined
}): MobileNativeChatTaskPlacement {
  const sightingsByRow = rows.map((row, index) =>
    nativeChatTaskSightings(row.blocks, turnKeys[index] ?? '')
  )
  if (sightingsByRow.every((sightings) => sightings.length === 0) && live.length === 0) {
    return NO_MOBILE_NATIVE_CHAT_TASK_PLACEMENT
  }
  const roster = buildNativeChatTaskRoster({ sightings: sightingsByRow.flat(), live, prompts })
  const cards = new Map<string, NativeChatTaskCard>()
  const taskRows = new Set<string>()
  const hidden = new Set<string>()
  const placed = new Set<string>()
  for (const [index, sightings] of sightingsByRow.entries()) {
    if (sightings.length === 0) {
      continue
    }
    const row = rows[index]!
    taskRows.add(row.id)
    const turnKey = turnKeys[index] ?? ''
    const card = roster.cards.get(turnKey)
    if (
      card &&
      !placed.has(card.key) &&
      sightings.some((sighting) => sighting.id === card.taskIds[0])
    ) {
      placed.add(card.key)
      cards.set(row.id, card)
      continue
    }
    if (mobileNativeChatBlocksBesideTasks(row.blocks).length === 0) {
      hidden.add(row.id)
    }
  }
  return { roster, cards, taskRows, hidden }
}

/** What the strip above the composer counts: the same roster, across every turn. */
export function mobileNativeChatTaskStrip({
  messages,
  live,
  prompts
}: {
  messages: readonly NativeChatMessage[]
  live: readonly NativeChatTaskReport[]
  prompts: readonly NativeChatTaskPrompt[]
}): NativeChatTaskStrip | null {
  return nativeChatTaskStrip(
    buildNativeChatTaskRoster({
      sightings: messages.flatMap((message) => nativeChatTaskSightings(message.blocks, '')),
      live,
      prompts
    })
  )
}
