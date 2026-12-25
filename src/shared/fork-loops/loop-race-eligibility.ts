import { frozenInputProblem } from '../../packages/plugin-sdk/handoff'
import { COMPARISON_METRIC_LIMIT } from '../../packages/plugin-sdk/objective-comparison'
import type { SetupRunPolicy } from '../quirky-yaml-hook-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../tui-agent-display-names'
import { raceMetrics } from './adaptive-objective'
import type { LoopBudgetRefusal } from './loop-budget-allocation'
import type { LoopExternalEffect } from './loop-checkpoint'
import { hasRubric } from './loop-config-capabilities'
import { RACE_NEEDS_ADAPTIVE } from './loop-race-config'
import type { LoopConfig, LoopState } from './loop-types'

/** What is wrong with an exact copy that every worker needs, by the handoff's own reasons. */
const COPY_REFUSALS = {
  'copy-withdrawn': 'required_grant_withdrawn',
  'copy-unconfirmed': 'required_grant_unknown',
  'copy-expired': 'required_expired',
  'copy-deleted': 'required_deleted',
  'copy-changed': 'required_content_changed',
  'copy-unavailable': 'required_content_unavailable'
} as const
type CopyRefusalCode = keyof typeof COPY_REFUSALS

export type RaceRefusalCode =
  | 'not-set-up'
  | 'standard-loop'
  | 'maintain-goal'
  | 'goal-needs-words'
  | 'rubric-goal'
  | 'loop-ended'
  | 'too-many-signals'
  | 'folder-workspace'
  | 'remote-host'
  | 'no-commit'
  | 'nested-folder'
  | 'submodules'
  | 'setup-policy-ask'
  | 'start-not-saved'
  | 'outside-effects'
  | 'concurrency'
  | 'share-missing'
  | 'effort-needs-model'
  | 'time-too-short'
  | 'no-room'
  | 'iterations'
  | 'agent-not-eligible'
  | 'race-open'
  | 'stale-revision'
  | 'not-comparable'
  | 'comparison-applies'
  | 'comparison-waves'
  | CopyRefusalCode
  /** Known only after one check worktree was made, so nothing here answers it. */
  | 'start-unmeasurable'

export type RaceRefusal = {
  code: RaceRefusalCode
  /** The part of the message that varies: a number, files, an agent or a reason. */
  detail: string | null
}

type RaceSettings = Pick<LoopConfig, 'adaptive' | 'budget' | 'caps' | 'race'>

const refuse = (code: RaceRefusalCode, detail: string | null = null): RaceRefusal => ({
  code,
  detail
})

/** Why these settings can never race, whatever the workspace is like. */
export function raceSettingsRefusal({
  adaptive,
  budget,
  caps,
  race
}: RaceSettings): RaceRefusal | null {
  if (!adaptive) {
    return refuse('standard-loop')
  }
  if (!race) {
    return refuse('not-set-up')
  }
  const { objective } = adaptive
  if (objective.kind === 'maintain') {
    return refuse('maintain-goal')
  }
  if (
    objective.kind === 'complete' &&
    objective.signals.some(({ probe }) => probe.kind === 'evaluator')
  ) {
    return refuse('goal-needs-words')
  }
  if (hasRubric(adaptive)) {
    return refuse('rubric-goal')
  }
  if (raceMetrics(objective).length > COMPARISON_METRIC_LIMIT) {
    return refuse('too-many-signals', `${COMPARISON_METRIC_LIMIT}`)
  }
  if (budget?.maxConcurrency !== undefined && budget.maxConcurrency < race.approaches.length) {
    return refuse('concurrency', `${budget.maxConcurrency}`)
  }
  if (caps.maxCostUsd !== undefined && race.workerCostUsd === null) {
    return refuse('share-missing')
  }
  const unpinned = race.approaches.find(({ effort, model }) => effort !== null && model === null)
  if (unpinned) {
    return refuse('effort-needs-model', TUI_AGENT_DISPLAY_NAMES[unpinned.agent])
  }
  // with no time left after the last wave, no result of it could ever be checked
  const workMinutes = race.waves * race.workerMinutes
  return race.wallMinutes <= workMinutes ? refuse('time-too-short', `${workMinutes}`) : null
}

/** What the host sees right before a race, gathered before it creates or reserves anything. */
export type RaceStartFacts = {
  config: RaceSettings
  loopState: LoopState
  /** False when the loop changed since the person looked. */
  isCurrentRevision: boolean
  hasOpenRace: boolean
  /** Null unless the race repeats another one. */
  comparison: {
    /** Whether that one can be repeated, and goal and machine are still its own. */
    matchesFirstRace: boolean
    hasOtherWaves: boolean
    applies: boolean
  } | null
  host: 'local' | 'remote'
  workspace: 'git-root' | 'git-subfolder' | 'folder'
  hasCommit: boolean
  submodules: readonly string[]
  /** Null when the host has no repository for the workspace, so it can't make the workers' worktrees. */
  setupPolicy: SetupRunPolicy | null
  /** Why some of the start could not be saved, with the files; null when all of it was. */
  unsavedReason: string | null
  effects: readonly Pick<LoopExternalEffect, 'kind'>[]
  /** An exact copy that the workers can't be given now. */
  copy: RaceRefusal | null
  /** Approved agents that can't launch here now, each with the pool's reason. */
  unavailableAgents: readonly { agent: string; reason: string }[]
  /** What the ledger answered for the whole race; null when it fits. */
  budget: LoopBudgetRefusal | null
}

/** What a refusal of the ledger means for a race. */
export function raceBudgetProblem(refusal: LoopBudgetRefusal | null): RaceRefusal | null {
  switch (refusal) {
    case null:
      return null
    case 'iterations-limit':
      return refuse('iterations')
    case 'concurrency-limit':
      return refuse('concurrency')
    case 'allowance-closed':
      return refuse('loop-ended')
    default:
      return refuse('no-room', refusal)
  }
}

function workspaceRefusal(facts: RaceStartFacts): RaceRefusal | null {
  if (facts.host === 'remote') {
    return refuse('remote-host')
  }
  if (facts.workspace === 'folder' || facts.setupPolicy === null) {
    return refuse('folder-workspace')
  }
  if (facts.workspace === 'git-subfolder') {
    return refuse('nested-folder')
  }
  if (!facts.hasCommit) {
    return refuse('no-commit')
  }
  if (facts.submodules.length > 0) {
    return refuse('submodules', facts.submodules.join(', '))
  }
  if (facts.setupPolicy === 'ask') {
    return refuse('setup-policy-ask')
  }
  if (facts.unsavedReason !== null) {
    return refuse('start-not-saved', facts.unsavedReason)
  }
  // a commit stays in the repository, where a worker's own copy has it too
  return facts.effects.some(({ kind }) => kind !== 'commit') ? refuse('outside-effects') : null
}

/** The first reason a race can't start, or null. Nothing may be created before it answers null. */
export function raceStartRefusal(facts: RaceStartFacts): RaceRefusal | null {
  if (facts.loopState === 'completed' || facts.loopState === 'stopped') {
    return refuse('loop-ended')
  }
  if (facts.hasOpenRace) {
    return refuse('race-open')
  }
  if (!facts.isCurrentRevision) {
    return refuse('stale-revision')
  }
  const settled = raceSettingsRefusal(facts.config) ?? workspaceRefusal(facts)
  if (settled) {
    return settled
  }
  if (facts.comparison?.applies) {
    return refuse('comparison-applies')
  }
  if (facts.comparison?.matchesFirstRace === false) {
    return refuse('not-comparable')
  }
  if (facts.comparison?.hasOtherWaves === false) {
    return refuse('comparison-waves')
  }
  if (facts.copy) {
    return facts.copy
  }
  const [unavailable] = facts.unavailableAgents
  return unavailable
    ? refuse('agent-not-eligible', `${unavailable.agent}: ${unavailable.reason}`)
    : raceBudgetProblem(facts.budget)
}

const copyText =
  (code: CopyRefusalCode) =>
  (number: string): string => {
    const copy = `exact copy ${number}`
    return `Every worker needs the same inputs, but ${frozenInputProblem(COPY_REFUSALS[code], copy) ?? `${copy} can't be used`}.`
  }

const REFUSAL_TEXT: Record<RaceRefusalCode, string | ((detail: string) => string)> = {
  'not-set-up': 'Set up competing approaches for this loop first.',
  'standard-loop': RACE_NEEDS_ADAPTIVE,
  'maintain-goal':
    'This goal watches a number and never finishes, so there is no result to compare.',
  'goal-needs-words':
    "This goal is judged from the agent's reply, so results can't be checked independently.",
  'rubric-goal': "This goal is judged by a rubric, which can't compare competing approaches yet.",
  'loop-ended': 'This loop has ended.',
  'too-many-signals': (limit) =>
    `Results can be compared on ${limit} required signals at most. Make some of them optional.`,
  'folder-workspace': "Quirky can't keep the workers apart in a folder workspace.",
  'remote-host': 'Competing approaches only run on the host that has the workspace.',
  'no-commit': 'This repository has no commit yet, so workers have nothing to start from.',
  'nested-folder':
    "This workspace is a folder inside a repository, so Quirky can't keep the workers apart.",
  submodules: (paths) =>
    `Files in submodules can't be saved, so Quirky can't copy them to the workers: ${paths}`,
  'setup-policy-ask':
    'This repository asks before each setup. Choose run or skip in its settings first.',
  'start-not-saved': (reason) =>
    `Some files can't be saved, so Quirky can't copy them to the workers: ${reason}`,
  'outside-effects':
    "This loop has changed something outside its files, and copies of the workspace can't keep that apart.",
  concurrency: (limit) =>
    limit
      ? `The loop allows ${limit} at a time. Raise that limit or use fewer workers.`
      : 'Other work of this loop is still running, or it allows fewer workers at a time.',
  'share-missing': 'This loop has a cost cap. Set the cost per worker.',
  'effort-needs-model': (agent) => `Choose a model for ${agent} before its effort.`,
  'time-too-short': (minutes) =>
    `The workers alone may take ${minutes} minutes. Give the whole race more, so results can be checked.`,
  'no-room': "What is left of the loop's budget doesn't cover every worker and the final check.",
  iterations: 'The loop has fewer iterations left than the race has workers.',
  'agent-not-eligible': (reason) => `An agent can't start here. ${reason}`,
  'race-open': "This loop's last race isn't finished.",
  'stale-revision': 'The loop has changed since you looked. Check it and try again.',
  'not-comparable':
    "The goal, the machine or the loop's inputs have changed since the first race, so the two can't be compared.",
  'comparison-applies':
    "A race that repeats an earlier one starts from old files, so its result can't be applied.",
  'comparison-waves':
    'Choose a number of waves that splits the workers evenly and that the first race did not use.',
  'copy-withdrawn': copyText('copy-withdrawn'),
  'copy-unconfirmed': copyText('copy-unconfirmed'),
  'copy-expired': copyText('copy-expired'),
  'copy-deleted': copyText('copy-deleted'),
  'copy-changed': copyText('copy-changed'),
  'copy-unavailable': copyText('copy-unavailable'),
  'start-unmeasurable': (reason) => `Quirky couldn't measure the goal in a fresh copy: ${reason}`
}

export function raceRefusalText({ code, detail }: RaceRefusal): string {
  const text = REFUSAL_TEXT[code]
  return typeof text === 'string' ? text : text(detail ?? '')
}

function isRaceRefusalCode(code: string): code is RaceRefusalCode {
  return Object.hasOwn(REFUSAL_TEXT, code)
}

function isCopyRefusalCode(code: string): code is CopyRefusalCode {
  return Object.hasOwn(COPY_REFUSALS, code)
}

/** Names the copy by its number only, because the text can reach devices that must not see more. */
export function raceCopyRefusal(reason: string, copy: number): RaceRefusal {
  const code = Object.keys(COPY_REFUSALS)
    .filter(isCopyRefusalCode)
    .find((entry) => COPY_REFUSALS[entry] === reason)
  return refuse(code ?? 'copy-unavailable', `${copy}`)
}

/** Whether a worker ended because it couldn't be given the same exact copies as the others. */
export function lacksCopies(reason: string | null): boolean {
  const code = reason === null ? undefined : raceRefusalFrom(reason)?.code
  return code !== undefined && isCopyRefusalCode(code)
}

const DETAIL = '\u0000'

/**
 * The refusal a host's message says, so a client can say it in its own language: an error carries
 * only text. Null for any other message, also for one that another version words differently.
 */
export function raceRefusalFrom(message: string): RaceRefusal | null {
  for (const code of Object.keys(REFUSAL_TEXT).filter(isRaceRefusalCode)) {
    if (raceRefusalText({ code, detail: null }) === message) {
      return refuse(code)
    }
    const [before, after] = raceRefusalText({ code, detail: DETAIL }).split(DETAIL)
    if (
      after !== undefined &&
      message.length > before.length + after.length &&
      message.startsWith(before) &&
      message.endsWith(after)
    ) {
      return refuse(code, message.slice(before.length, message.length - after.length))
    }
  }
  return null
}
