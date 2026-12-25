import { z } from 'zod'

/** What opening the preset would do with one step now. */
export type PresetOutcome = 'reuse' | 'open' | 'show' | 'skipped' | 'missing' | 'permission'

/** Fixed codes, so a reason never repeats what another part of the host said. */
const presetReasons = [
  'other_workspace',
  'remote',
  'offline',
  'unsupported',
  'provider_off',
  'no_answer',
  'no_window',
  'agent_unavailable',
  'deleted',
  'source_missing',
  'ambiguous',
  'replaced',
  'start_unresolved'
] as const
export type PresetReason = (typeof presetReasons)[number]

/** Something to know about a step that opens all the same. */
export type PresetNote =
  | 'rebound'
  | 'changed'
  /** Nobody could tell whether it is open. */
  | 'unsure'
  /** Its own tab is there, but shows something else now. */
  | 'elsewhere'

export const runStatusSchema = z.enum([
  'pending',
  'sending',
  'unknown',
  'reused',
  'opened',
  'shown',
  'skipped',
  'missing',
  'failed',
  'review',
  'started',
  'closed'
])
export type RunStatus = z.infer<typeof runStatusSchema>
/** Not opened yet, or nobody has said yet whether it was. */
export const UNFINISHED: readonly RunStatus[] = ['pending', 'sending', 'unknown']

export const runReasonSchema = z.enum([
  ...presetReasons,
  'elsewhere',
  'never_opened',
  /** Another Quirky keeps the tabs of this workspace. */
  'not_owned',
  /** Its resource points elsewhere than when the run was reviewed. */
  'preset_changed'
])
export type RunReason = z.infer<typeof runReasonSchema>
