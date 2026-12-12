// What a work run shows, decided from its current state alone: live or settled, the reader's
// Work detail, and any open or closed choice the reader made by hand. Failures always show.

import type { NativeChatWorkDetail } from './native-chat-appearance-settings'
import {
  nativeChatWorkRunStepFailed,
  nativeChatWorkRunStepRunning,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

export type NativeChatWorkRunDisclosure = {
  /** The run is open to every step; the disclosure button's expanded state. */
  expanded: boolean
  /** Steps drawn under the summary, in source order. */
  visible: string[]
  /** Members left out of `visible`; when some steps show, "Show N more steps" reveals these. */
  omitted: number
  /** A live run's steps in progress, in source order, which it shows even while folded. */
  current: string[]
}

/**
 * A run's disclosure. A manual choice wins through settlement and Work detail changes. Without
 * one, a live run shows only its steps still in progress, so parallel calls each stay in view; a
 * settled run follows Work detail: Compact folds, Detailed opens. Failed steps show however the
 * run is folded.
 */
export function nativeChatWorkRunDisclosure({
  steps,
  live,
  workDetail,
  override
}: {
  steps: readonly NativeChatWorkRunStep[]
  live: boolean
  workDetail: NativeChatWorkDetail
  /** The reader's own open (true) or closed (false) choice for this run, if any. */
  override: boolean | undefined
}): NativeChatWorkRunDisclosure {
  const current = live
    ? steps.flatMap((step) => (nativeChatWorkRunStepRunning(step) ? [step.key] : []))
    : []
  const expanded = override ?? (!live && workDetail === 'detailed')
  if (expanded) {
    return { expanded, visible: steps.map((step) => step.key), omitted: 0, current }
  }
  const running = new Set(current)
  const visible = steps.flatMap((step) =>
    nativeChatWorkRunStepFailed(step) || running.has(step.key) ? [step.key] : []
  )
  return { expanded, visible, omitted: steps.length - visible.length, current }
}

/**
 * Whether a run's header reads as working: its turn is live and the run is the turn's latest row,
 * or the disclosure still shows a step in progress. Narration after a running command closes the
 * run in the plan, but the header keeps its spinner and clock until that step settles.
 */
export function nativeChatWorkRunWorking({
  live,
  trailing,
  disclosure
}: {
  live: boolean
  trailing: boolean
  disclosure: Pick<NativeChatWorkRunDisclosure, 'current'>
}): boolean {
  return live && (trailing || disclosure.current.length > 0)
}

/** A manual choice, kept per step so it follows the run's members wherever they land. */
export type NativeChatWorkRunOverride = { open: boolean; at: number }

export type NativeChatWorkRunOverrides = ReadonlyMap<string, NativeChatWorkRunOverride>

/** Bounded, so a chat that ran for a day does not hold every choice it ever made. */
export const MAX_NATIVE_CHAT_WORK_RUN_OVERRIDES = 2048

/**
 * The reader's choice for a run with these members: the most recent choice made on any of them.
 * A page that prepends older steps or a prompt that joins two runs keeps the choice, because the
 * run still holds the steps it was made on.
 */
export function nativeChatWorkRunOverride(
  overrides: NativeChatWorkRunOverrides,
  stepKeys: readonly string[]
): boolean | undefined {
  let chosen: NativeChatWorkRunOverride | undefined
  for (const key of stepKeys) {
    const override = overrides.get(key)
    if (override && (chosen === undefined || override.at > chosen.at)) {
      chosen = override
    }
  }
  return chosen?.open
}

/** `overrides` with a choice made now on a run with these members. */
export function withNativeChatWorkRunOverride(
  overrides: NativeChatWorkRunOverrides,
  stepKeys: readonly string[],
  open: boolean,
  at: number
): Map<string, NativeChatWorkRunOverride> {
  const next = new Map(overrides)
  for (const key of stepKeys) {
    next.delete(key)
    next.set(key, { open, at })
  }
  for (const oldest of next.keys()) {
    if (next.size <= MAX_NATIVE_CHAT_WORK_RUN_OVERRIDES) {
      break
    }
    next.delete(oldest)
  }
  return next
}
