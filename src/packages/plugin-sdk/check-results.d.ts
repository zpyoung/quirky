export const CHECK_RESULT_VERSION: 1
export const CHECK_EVIDENCE_LIMIT: 16

export type CheckStatus =
  | 'passed'
  | 'failed'
  | 'pending'
  | 'canceled'
  | 'skipped'
  | 'unavailable'
  | 'stale'

export const CHECK_STATUSES: readonly CheckStatus[]

export type CheckInput =
  | {
      kind: 'git-worktree'
      base: string | null
      /** Head commit or tree object ID. */
      head: string
      /** SHA-256 of the relevant uncommitted inputs, or 'clean' when there are none. */
      changes: string
    }
  /** SHA-256 over the paths and contents of a declared file set. */
  | { kind: 'folder-manifest'; manifest: string }
  | { kind: 'unsaved-buffer'; buffer: string }
  | { kind: 'unavailable'; reason: string }

/** Everything a result is bound to. A null digest or environment means unknown. */
export type CheckExpectation = {
  version: 1
  checkId: string
  member: { key: string; host: string }
  input: CheckInput
  testDigest: string | null
  configDigest: string | null
  environment: string | null
  requirementRevision: string | null
  grant: { id: string; revision: string } | null
  attempt: number
}

export type CheckResult = CheckExpectation & {
  status: CheckStatus
  reason: string | null
  observedAt: string
  evidence: { id: string; digest: string | null }[]
}

export type CheckApplicability = {
  applicability: 'applies' | 'stale' | 'unavailable' | 'not-certifying'
  reasons: string[]
}

/** Both values are validated, so wire data can be passed as received. */
export function assessCheckResult(result: unknown, expected: unknown): CheckApplicability

export function isCheckInput(value: unknown): value is CheckInput
export function isSameCheckInput(left: CheckInput, right: CheckInput): boolean
