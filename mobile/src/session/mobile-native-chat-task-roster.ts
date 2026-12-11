// Where the phone draws each task card, from the roster desktop also reads: the card sits on the
// first row of its turn that names one of its tasks, and every other row's roster blocks and task
// sentences draw nowhere, so a task shows once.

import type { AgentSessionBackgroundTask } from '../../../src/shared/agent-session-wire'
import { claimBackgroundTaskTwins } from '../../../src/shared/native-chat-background-task-row'
import { withoutSubagentGroupTwins } from '../../../src/shared/native-chat-subagent-summary'
import {
  buildNativeChatTaskRoster,
  nativeChatBackgroundTaskState,
  nativeChatTaskSightings,
  nativeChatTaskStrip,
  type NativeChatTaskCard,
  type NativeChatTaskPrompt,
  type NativeChatTaskReport,
  type NativeChatTaskRoster,
  type NativeChatTaskStrip
} from '../../../src/shared/native-chat-task-roster'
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
  return [...view.settledTasks, ...view.tasks].map((task) => ({
    id: task.id,
    kind: 'task',
    taskKind: task.kind,
    label: task.description ?? task.name ?? '',
    state: nativeChatBackgroundTaskState(task.state),
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt })
  }))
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
  roster: buildNativeChatTaskRoster({ sightings: [] }),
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
