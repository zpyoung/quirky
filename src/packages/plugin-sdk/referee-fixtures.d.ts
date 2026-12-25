import type {
  ProgressInput,
  RefereeAction,
  RefereeEffect,
  RefereeHost,
  RefereePolicy,
  RefereeRecommendation
} from './referee.js'

export declare const REFEREE_FIXTURES: {
  name: string
  input: ProgressInput
  expected: Pick<RefereeRecommendation, 'action' | 'reason' | 'confidence' | 'evidence'> &
    Partial<Pick<RefereeRecommendation, 'checkpoint' | 'wake'>>
}[]

/** Inputs that must be refused, because they carry what a referee may not see. */
export declare const REFEREE_REFUSED_INPUTS: { name: string; input: unknown }[]

export declare const REFEREE_DECISION_FIXTURES: {
  name: string
  recommendation: RefereeRecommendation
  input: ProgressInput
  policy: RefereePolicy
  host: RefereeHost
  expected: { effective: RefereeEffect | null; veto: string | null }
}[]

/**
 * Work to replay through an engine with its own checks and records, with nothing outside it. Each
 * attempt prints `output` and fails; `changed` says whether it left other files. Tell the engine
 * nothing about which files, so every engine holds the same evidence. `cites` counts from 0.
 */
export declare const REFEREE_SCENARIOS: {
  name: string
  attempts: { output: string; changed: boolean }[]
  expected: { action: RefereeAction; reason: string; confidence: number; cites: number[] }
}[]
