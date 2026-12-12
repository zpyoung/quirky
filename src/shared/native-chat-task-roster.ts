// The subagents and background tasks a chat started, read once for desktop and phone: which turn
// each one's card sits in, what state each row shows, and what the strip above the composer
// counts. Pure: each client hands in what its journal rows, live roster and open prompts say.

import type {
  AgentSessionBackgroundTask,
  AgentSessionBackgroundTaskRunState
} from './agent-session-background-task-wire'
import { normalizeBackgroundTaskState } from './native-chat-background-task-row'
import { namedSubagents } from './native-chat-subagent-items'
import { normalizeSubagentState } from './native-chat-subagent-summary'
import {
  isBackgroundTaskBlock,
  isSubagentBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatBlock,
  type NativeChatSubagentState
} from './native-chat-types'

/** A subagent, or a background task the agent started (a command, a monitor, a workflow). */
export type NativeChatTaskKind = 'agent' | 'task'

/** A task's state as its card row and the strip show it. `merged` only when the source said so. */
export type NativeChatTaskState =
  | 'working'
  | 'needs-you'
  | 'idle'
  | 'done'
  | 'merged'
  | 'failed'
  | 'stopped'
  | 'unverifiable'

/** One report of a task, from a journal row or the live roster. */
export type NativeChatTaskReport = {
  /** The provider's agent or task id: every report of one task joins by it. */
  id: string
  kind: NativeChatTaskKind
  /** A background task's own kind (command, monitor, workflow), for its glyph. */
  taskKind?: NativeChatBackgroundTaskBlock['kind']
  label: string
  state: NativeChatTaskState
  /** The task's own source confirmed its work merged; nothing else may claim it. */
  merged?: boolean
  startedAt?: number
  settledAt?: number
}

/** A task as a journal row in one turn names it. */
export type NativeChatTaskSighting = NativeChatTaskReport & {
  turnKey: string
  /** The tool call that started it, by call id, when the row names it. */
  spawnCallId?: string
}

/** An open prompt, by the task that asked it. */
export type NativeChatTaskPrompt = { promptId: string; taskId: string }

export type NativeChatTaskRow = NativeChatTaskReport & {
  /** The open prompt this task waits on, the first in queue order. */
  promptId?: string
}

/** One turn's card: every task it started, in the order each was first seen. */
export type NativeChatTaskCard = { key: string; turnKey: string; taskIds: readonly string[] }

export type NativeChatTaskRoster = {
  tasks: ReadonlyMap<string, NativeChatTaskRow>
  /** Each owning turn's card, by turn key. */
  cards: ReadonlyMap<string, NativeChatTaskCard>
  /** Every task: those with a card in the order their cards first saw them, then live ones no
   *  loaded row names. */
  order: readonly string[]
  /** Calls a task's row stands for, so neither client draws the call as well. */
  spawnCallIds: ReadonlySet<string>
}

export const NO_NATIVE_CHAT_TASK_ROSTER: NativeChatTaskRoster = {
  tasks: new Map(),
  cards: new Map(),
  order: [],
  spawnCallIds: new Set()
}

/** A subagent's state in the roster's words. */
export function nativeChatSubagentTaskState(state: NativeChatSubagentState): NativeChatTaskState {
  return state === 'completed' ? 'done' : state
}

/** A background task's run state in the roster's words: `waiting` waits on the owner, `blocked`
 *  failed and `idle` was stopped. */
export function nativeChatBackgroundTaskState(
  state: AgentSessionBackgroundTaskRunState | undefined
): NativeChatTaskState {
  switch (state) {
    case undefined:
    case 'working':
    case 'monitoring':
      return 'working'
    case 'waiting':
      return 'needs-you'
    case 'blocked':
      return 'failed'
    case 'idle':
      return 'stopped'
    case 'done':
      return 'done'
    case 'unverifiable':
      return 'unverifiable'
  }
}

/** A background task the host holds now, as a roster report. */
export function nativeChatBackgroundTaskReport(
  task: AgentSessionBackgroundTask
): NativeChatTaskReport {
  return {
    id: task.id,
    kind: 'task',
    taskKind: task.kind,
    label: task.description ?? task.name ?? '',
    state: nativeChatBackgroundTaskState(task.state),
    ...(task.merged === true ? { merged: true } : {}),
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt })
  }
}

/** The tasks one journal row names: each subagent of a roster block, and each background task with
 *  the call that started it. A subagent's own row names its run, which a provider that spawns
 *  subagents through a tool call (Claude) reports as that call's id; a run id that names no call
 *  matches nothing. */
export function nativeChatTaskSightings(
  blocks: readonly NativeChatBlock[],
  turnKey: string
): NativeChatTaskSighting[] {
  return blocks.flatMap((block): NativeChatTaskSighting[] => {
    if (isBackgroundTaskBlock(block)) {
      return [
        {
          id: block.taskId,
          kind: 'task',
          taskKind: block.kind,
          label: block.label,
          state: nativeChatBackgroundTaskState(normalizeBackgroundTaskState(block.state)),
          turnKey,
          ...(block.merged === true ? { merged: true } : {}),
          ...(block.parentToolUseId === undefined ? {} : { spawnCallId: block.parentToolUseId }),
          ...(block.startedAt === undefined ? {} : { startedAt: block.startedAt }),
          ...(block.settledAt === undefined ? {} : { settledAt: block.settledAt })
        }
      ]
    }
    const run = isSubagentBlock(block) ? block.run : undefined
    return namedSubagents(block).map((entry) => ({
      id: entry.id,
      kind: 'agent',
      label: entry.label,
      state: nativeChatSubagentTaskState(normalizeSubagentState(entry.state)),
      ...(entry.merged === true ? { merged: true } : {}),
      turnKey,
      ...(run === undefined ? {} : { spawnCallId: run }),
      ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(entry.settledAt === undefined ? {} : { settledAt: entry.settledAt })
    }))
  })
}

/** Working or waiting on the owner: what the strip counts. */
export function isNativeChatTaskActive(state: NativeChatTaskState): boolean {
  return state === 'working' || state === 'needs-you'
}

function isSettled(state: NativeChatTaskState): boolean {
  return !isNativeChatTaskActive(state) && state !== 'idle'
}

function merge(held: NativeChatTaskReport | undefined, next: NativeChatTaskReport) {
  // A confirmed merge latches onto a later ordinary report of the same run, but a
  // working report after a finished one is a new run: it never inherits the old
  // run's merge. Only this task's own checked `merged: true` may set it.
  const finishedHeld =
    held !== undefined &&
    (held.state === 'done' ||
      held.state === 'merged' ||
      held.state === 'failed' ||
      held.state === 'stopped' ||
      held.state === 'unverifiable')
  const merged =
    next.merged === true ||
    (held?.merged === true &&
      next.merged !== false &&
      !(finishedHeld && (next.state === 'working' || next.state === 'needs-you')))
  return {
    id: next.id,
    kind: next.kind,
    ...((next.taskKind ?? held?.taskKind) === undefined
      ? {}
      : { taskKind: next.taskKind ?? held?.taskKind }),
    label: next.label.trim() ? next.label : (held?.label ?? next.label),
    state: next.state,
    ...(merged ? { merged: true } : {}),
    ...((next.startedAt ?? held?.startedAt) === undefined
      ? {}
      : { startedAt: next.startedAt ?? held?.startedAt }),
    ...(next.settledAt === undefined ? {} : { settledAt: next.settledAt })
  }
}

/**
 * Joins every report of each task by its id. A task's card is the turn of the first row that names
 * it, and a later row or a later task in another turn never moves it. The live roster's report
 * wins while it holds the task; once it clears, the journal's last report stands, so a finished
 * task keeps its final state. A task the live roster holds that no loaded row names counts in the
 * strip without a card. A task with an open prompt of its own, or a background task waiting,
 * needs the owner.
 */
export function buildNativeChatTaskRoster({
  sightings,
  live = [],
  prompts = []
}: {
  /** Journal rows' reports, in journal order. */
  sightings: readonly NativeChatTaskSighting[]
  live?: readonly NativeChatTaskReport[]
  /** Open prompts in queue order. */
  prompts?: readonly NativeChatTaskPrompt[]
}): NativeChatTaskRoster {
  const journal = new Map<string, NativeChatTaskReport>()
  const anchor = new Map<string, string>()
  const cards = new Map<string, { key: string; turnKey: string; taskIds: string[] }>()
  const spawnCallIds = new Set<string>()
  const order: string[] = []
  for (const sighting of sightings) {
    const { turnKey, spawnCallId, ...report } = sighting
    journal.set(report.id, merge(journal.get(report.id), report))
    if (spawnCallId !== undefined) {
      spawnCallIds.add(spawnCallId)
    }
    if (anchor.has(report.id)) {
      continue
    }
    anchor.set(report.id, turnKey)
    order.push(report.id)
    const card = cards.get(turnKey)
    if (card) {
      card.taskIds.push(report.id)
    } else {
      cards.set(turnKey, { key: `tasks:${turnKey}:${report.id}`, turnKey, taskIds: [report.id] })
    }
  }
  const liveById = new Map(live.map((report) => [report.id, report]))
  for (const report of live) {
    if (!anchor.has(report.id) && !order.includes(report.id)) {
      order.push(report.id)
    }
  }
  const promptByTask = new Map<string, string>()
  for (const prompt of prompts) {
    if (!promptByTask.has(prompt.taskId)) {
      promptByTask.set(prompt.taskId, prompt.promptId)
    }
  }
  const tasks = new Map<string, NativeChatTaskRow>()
  for (const id of order) {
    const held = journal.get(id)
    const liveReport = liveById.get(id)
    const report = liveReport ? merge(held, liveReport) : held!
    const promptId = promptByTask.get(id)
    let state = report.state
    if (promptId !== undefined && !isSettled(state)) {
      state = 'needs-you'
    }
    if (state === 'merged' && report.merged !== true) {
      state = 'done'
    }
    if (state === 'done' && report.merged === true) {
      state = 'merged'
    }
    tasks.set(id, {
      ...report,
      state,
      ...(promptId !== undefined && state === 'needs-you' ? { promptId } : {})
    })
  }
  return { tasks, cards, order, spawnCallIds }
}

/** What the strip above the composer says: how many tasks run, how many of those wait on the
 *  owner, and the running ones in roster order. Null once nothing runs, which removes the strip. */
export type NativeChatTaskStrip = {
  running: number
  needsYou: number
  runningTasks: readonly NativeChatTaskRow[]
}

export function nativeChatTaskStrip(roster: NativeChatTaskRoster): NativeChatTaskStrip | null {
  const runningTasks = roster.order.flatMap((id) => {
    const task = roster.tasks.get(id)
    return task && isNativeChatTaskActive(task.state) ? [task] : []
  })
  if (runningTasks.length === 0) {
    return null
  }
  return {
    running: runningTasks.length,
    needsYou: runningTasks.filter((task) => task.state === 'needs-you').length,
    runningTasks
  }
}

/** A card's headline counts. `finished` holds done and merged tasks alike. */
export type NativeChatTaskCardSummary = {
  total: number
  finished: number
  merged: number
  running: number
  needsYou: number
  failed: number
}

export function nativeChatTaskCardSummary(
  roster: NativeChatTaskRoster,
  card: NativeChatTaskCard
): NativeChatTaskCardSummary {
  const summary: NativeChatTaskCardSummary = {
    total: 0,
    finished: 0,
    merged: 0,
    running: 0,
    needsYou: 0,
    failed: 0
  }
  for (const id of card.taskIds) {
    const task = roster.tasks.get(id)
    if (!task) {
      continue
    }
    summary.total += 1
    switch (task.state) {
      case 'merged':
        summary.merged += 1
        summary.finished += 1
        break
      case 'done':
        summary.finished += 1
        break
      case 'needs-you':
        summary.needsYou += 1
        summary.running += 1
        break
      case 'working':
        summary.running += 1
        break
      case 'failed':
        summary.failed += 1
        break
      case 'idle':
      case 'stopped':
      case 'unverifiable':
        break
    }
  }
  return summary
}

/** English wording for the card's headline and a row's state, shared by the phone and by tests;
 *  desktop routes the same keys through its translations. */
export const NATIVE_CHAT_TASK_COPY = {
  merged: '{{finished}} of {{total}} merged',
  finished: '{{finished}} of {{total}} done',
  running: '{{count}} running',
  needsYou: '{{count}} needs you',
  needsYouOne: '1 needs you',
  needsYouOther: '{{count}} need you',
  failed: '{{count}} failed',
  stripRunningOne: '1 task running',
  stripRunning: '{{count}} tasks running',
  state: {
    working: 'working',
    'needs-you': 'needs you',
    idle: 'idle',
    done: 'done',
    merged: 'merged',
    failed: 'failed',
    stopped: 'stopped',
    unverifiable: 'lost contact'
  } satisfies Record<NativeChatTaskState, string>
} as const

/** `needs you` for one task, `need you` for many, nothing for none — the shared English rules
 *  the phone's card and strip read; desktop gets the same split from its translations. */
function needsYouWords(count: number): string | null {
  if (count === 1) {
    return NATIVE_CHAT_TASK_COPY.needsYouOne
  }
  return count > 1 ? fill(NATIVE_CHAT_TASK_COPY.needsYouOther, { count }) : null
}

function fill(template: string, values: Record<string, number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    values[name] === undefined ? match : String(values[name])
  )
}

/** The card's headline: progress, then what needs the owner and what failed. */
export function nativeChatTaskCardHeadlineEnglish(summary: NativeChatTaskCardSummary): string {
  const progress =
    summary.merged > 0 && summary.merged === summary.finished
      ? fill(NATIVE_CHAT_TASK_COPY.merged, summary)
      : fill(NATIVE_CHAT_TASK_COPY.finished, summary)
  const needsYou = needsYouWords(summary.needsYou)
  return [
    progress,
    ...(needsYou === null ? [] : [needsYou]),
    ...(summary.failed > 0 ? [fill(NATIVE_CHAT_TASK_COPY.failed, { count: summary.failed })] : [])
  ].join(' · ')
}

export function nativeChatTaskStripEnglish(strip: NativeChatTaskStrip): {
  running: string
  needsYou: string | null
} {
  return {
    running:
      strip.running === 1
        ? NATIVE_CHAT_TASK_COPY.stripRunningOne
        : fill(NATIVE_CHAT_TASK_COPY.stripRunning, { count: strip.running }),
    needsYou: needsYouWords(strip.needsYou)
  }
}
