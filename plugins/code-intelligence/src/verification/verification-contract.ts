import type { EarlierRequirementReview, RequirementVerdict } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { behaviorInput, type BehaviorChange } from '../behavior/behavior-contract'
import { digestOf, digestSchema } from '../content-digest'
import type { SourceRange } from '../extraction/module-facts'
import type { FlowResult } from '../flow/flow-contract'
import { obligationQuestion, traceInput } from '../mapping/mapping-contract'
import type { approvalOfScope, countsOf } from '../mapping/objective-page'
import type { RequirementRow } from '../mapping/requirement-rows'

export const GAP_LIMITS = {
  /** Changes one comparison reads, the most material first. */
  changes: 200,
  /** Changes cited beside one obligation, for each kind of citation. */
  cited: 10,
  /** IDs of changes that no link leads to. */
  unlinked: 20
} as const

export const gapsInput = z.strictObject({
  workspaceId: traceInput.shape.workspaceId,
  /** Another index of this workspace than the one of its saved files. */
  generationId: digestSchema.optional(),
  /** Leave it out for the only running objective of the workspace. */
  of: obligationQuestion.optional(),
  /** The version to compare with, which shows what changed in linked code. */
  before: z.strictObject({ generationId: digestSchema }).optional(),
  /** Compare only these files. */
  paths: behaviorInput.shape.paths,
  /** Answer only when the index still describes the workspace. */
  requireCurrent: z.boolean().default(false),
  /**
   * `gaps`: an open link, a cited change or no current pass. `attention` leaves out a missing pass
   * that the whole answer explains. `changed`: only what this comparison changed.
   */
  show: z.enum(['gaps', 'attention', 'changed', 'all']).default('gaps'),
  cursor: z
    .string()
    .regex(/^[a-f0-9]{32}\.[a-f0-9]{32}$/)
    .optional()
})
export type GapsInput = z.output<typeof gapsInput>

/** Why a requirement isn't verified, in the order that they are shown. */
const PROOF_REASONS = [
  'changed_during_review',
  'no_review',
  'files_changed',
  'text_changed',
  'corrected_since',
  'check_changed',
  'review_setup_changed',
  'other_machine',
  'partly_met',
  'not_met',
  'reviewer_unsure',
  'workspace_unread',
  'withdrawn',
  'unknown'
] as const
export type ProofReason = (typeof PROOF_REASONS)[number]

const REASON_OF: Readonly<Record<string, ProofReason>> = {
  inputs_changed_during_review: 'changed_during_review',
  missing_result: 'no_review',
  input_changed: 'files_changed',
  requirement_changed: 'text_changed',
  attempt_superseded: 'corrected_since',
  test_changed: 'check_changed',
  config_changed: 'review_setup_changed',
  environment_changed: 'other_machine',
  requirement_partial: 'partly_met',
  requirement_missing: 'not_met',
  requirement_unverified: 'reviewer_unsure',
  workspace_unreadable: 'workspace_unread',
  marked_stale: 'withdrawn'
}

/** These only say that the code beside them follows. */
const isCarrier = (code: string): boolean =>
  code.startsWith('status_') || code === 'current_input_unavailable'

type Judged = Pick<RequirementVerdict, 'verdict' | 'applicability' | 'reasons' | 'late'>

export function isVerified({ verdict, applicability }: Omit<Judged, 'reasons' | 'late'>): boolean {
  return verdict === 'met' && applicability === 'applies'
}

/** The verifier's codes in words that every surface shares. Empty only for what is verified. */
export function proofReasons(judged: Judged): ProofReason[] {
  if (isVerified(judged)) {
    return []
  }
  const { reasons, late } = judged
  const found = new Set(
    reasons
      .filter((code) => !isCarrier(code) && !(late && code === 'input_changed'))
      .map((code) => (Object.hasOwn(REASON_OF, code) ? REASON_OF[code]! : 'unknown'))
  )
  // A late review covers no version of the files, whatever else changed since.
  if (late) {
    found.add('changed_during_review')
  }
  return found.size === 0 ? ['unknown'] : PROOF_REASONS.filter((reason) => found.has(reason))
}

/** What keeps a requirement from being verified now. Null when nothing does. */
export type Coverage =
  | 'no_result'
  | 'result_stale'
  | 'result_unavailable'
  | 'verification_unavailable'
  | 'contradicted'

/** The review behind a verdict, with the tested digests, and never what the reviewer wrote. */
export type RequirementProof = Omit<RequirementVerdict, 'id' | 'digest' | 'required'> & {
  findingId: string | null
  /** Only when an independent review passed and applies to the files as they are now. */
  verified: boolean
  /** Only from an independent review of the files as they are now. */
  contradicted: 'partial' | 'missing' | null
  coverage: Coverage | null
  /** Empty for what is verified, and when `verification.state` says why there is no verdict. */
  why: ProofReason[]
  history?: { entries: EarlierRequirementReview[]; earlierOmitted: number }
}

type Lines = { path: string; range: SourceRange; contentDigest: string }

/** One change of `compare_behavior`, with the first lines it cites on each side. */
export type CitedChange = Pick<BehaviorChange, 'id' | 'kind' | 'materiality'> & {
  path: string
  symbol: string | null
  before: Lines | null
  after: Lines | null
}

/** Where the verdicts come from. The verifier judged the workspace as it was at `asOfMs`. */
export type Verification = {
  /** `unavailable`: Heimdall couldn't be asked. The links and the changes are still shown. */
  state: 'read' | 'other_workspace' | 'workspace_gone' | 'unavailable'
  /** Whether any review was ever recorded for the objective. Null when nobody could say. */
  hasResults: boolean | null
  asOfMs: number | null
  workspaceRead: 'yes' | 'not_needed' | 'timed_out' | 'failed' | null
}

/** One obligation with its links, or links whose text is gone, beside the changes to linked code. */
export type GapRow = RequirementRow & {
  /** Null when a confirmed link holds. */
  findingId: string | null
  changeIds: string[]
  /** Something changed near a link, and nobody can say that it is the linked code. */
  unresolvedChangeIds: string[]
  changesOmitted: number
  /** Whether all linked code was compared, so that no change listed means that none was found. */
  linkedCodeCompared: boolean
}

/** How two versions differ, in short. `changes` of the answer has only what linked code cites. */
export type ComparedVersions = {
  status: 'ok' | 'partial' | 'empty' | 'unavailable'
  reason?: string
  /** False when changes can be missing. */
  complete: boolean
  changesOmitted: number
  limits: string[]
  /** Changes that no link of the objective leads to. Null when a change or a link wasn't read. */
  unlinked: { count: number; ids: string[] } | null
}

export type GapsAnswer = {
  status: 'ok'
  objectiveId: string
  generation: NonNullable<FlowResult['generation']> | null
  verification: Verification
  /** Over the whole objective, whatever is shown. A number is null when nobody can know it. */
  counts?: {
    links: ReturnType<typeof countsOf>
    requirements: {
      total: number
      planned: number | null
      verified: number | null
      contradicted: number | null
    }
  }
  /** Each requirement of this page once, by its ID. */
  requirements: Record<string, RequirementProof>
  obligations: GapRow[]
  /** Each change that this page cites once, by its ID. */
  changes: Record<string, CitedChange>
  compared: ComparedVersions | null
  limits: string[]
  cursor: string | null
  ownership: 'unavailable'
} & ReturnType<typeof approvalOfScope>

type Named = { objectiveId: string; requirementId: string; digest: string | null }

/** Equal for every scenario of a requirement, and after an edit that its proof doesn't rest on. */
export function proofFindingId(
  { objectiveId, requirementId, digest }: Named,
  { coverage, inputDigest }: Pick<RequirementProof, 'coverage' | 'inputDigest'>
): string | null {
  return coverage === null
    ? null
    : digestOf(['proof', objectiveId, requirementId, digest, coverage, inputDigest])
}

export function linkFindingId(
  { objectiveId, requirementId, digest, scenarioId }: Named & { scenarioId: string | null },
  linkIds: readonly string[]
): string {
  const links = [...new Set(linkIds)].sort()
  return digestOf(['link', objectiveId, requirementId, digest, scenarioId, links])
}
