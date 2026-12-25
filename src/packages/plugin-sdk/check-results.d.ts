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

export type VerificationKind =
  | 'diagnostics'
  | 'tests'
  | 'ui'
  | 'mobile'
  | 'migration'
  | 'performance'
  | 'policy'
  | 'requirement'

/** `unverified` is a behavior nothing has shown yet; every other word is about a run. */
export type VerificationStatus =
  | 'passed'
  | 'failed'
  | 'pending'
  | 'skipped'
  | 'unavailable'
  | 'stale'
  | 'canceled'
  | 'unverified'

export type VerificationItem = {
  /** The same on every surface, and across restarts. */
  id: string
  title: string
  kind: VerificationKind
  /** Where the repository lets it run; absent when it can't run anywhere. */
  runner?: 'local' | 'ci'
  status: VerificationStatus
  reason: string | null
  /** The repository's own words for why it doesn't run this check. */
  note?: string
  /** `url` is the run's own page, when a provider keeps one. */
  evidence: { id: string; url?: string }[]
  /** For tests that passed: whether an earlier run of them failed first. */
  before?: 'failed' | 'not-captured'
  /** Proposals that asked for this check. They never decide its status. */
  suggestedBy?: string[]
}

/** What one revision of a chat's files needs checked. It says nothing about whether to deliver. */
export type VerificationChecklist = {
  version: 1
  /** Digest of what the list says, so two copies can be compared. */
  revision: string
  /** The contents every status was judged against. */
  input: { kind: string; id: string | null }
  checkedAt: number
  /** `unknown`: the changed files couldn't be read, so every check the repository has is listed. */
  impact: 'known' | 'unknown'
  /** `none`: no source of approved requirements, so a missing behavior can't show. */
  requirements: { coverage: 'none' | 'current' | 'last-known'; revision: string | null }
  items: VerificationItem[]
  /** Items left out for size. */
  omitted: number
  /** Every item that hasn't passed, the omitted ones included. */
  openCount: number
  /** A later list of the chat replaced this one. */
  superseded?: boolean
  /** Set once the chat's turn has ended, when Quirky decided about a correction for its request. */
  correction?: VerificationCorrection
  /** Set once the agent finished a request's work, when there is something to say about that. */
  claim?: CompletionClaim
}

/** The end of an agent's work beside the checks. It's advice: only the items hold verdicts, and only
 *  a pass that applies to the present inputs clears a warning. */
export type CompletionClaim = {
  /** `turn:<digest>` of the turn the agent finished. */
  id: string
  /** What it said about single checks in a structured report. A check missing here got no known
   *  claim, whatever the reply's prose says. */
  reported: { item: string; said: 'passed' | 'failed' | 'not-run'; evidence: string }[]
  /** Test commands in this request that are a run of no listed check. They verify nothing. */
  observed: { evidence: string; outcome: 'succeeded' | 'failed' | 'unknown' }[]
  /** Observe's record of that turn. It never verifies anything. */
  trace: CompletionTrace
  /** What lacks a pass on the present inputs. It follows the items under the same `id` until a later
   *  list replaces this one, so it isn't what was open when the claim was made. */
  warnings: CompletionWarning[]
  /** How its checks changed after the claim, oldest first. The first change of an item says `from`
   *  what it stood at then. */
  later: CompletionUpdate[]
}

export type CompletionTrace = {
  /** `off`: nothing is collected, so calls missing from the chat can't be known. `incomplete`: some
   *  of the turn isn't in it, or not yet. `unavailable`: it couldn't be read. */
  state: 'recorded' | 'incomplete' | 'off' | 'unavailable'
  /** Event IDs: the turn's end, then its failed calls. */
  evidence: string[]
}

export type CompletionWarningKind =
  /** The check fails on the present inputs, and hadn't passed on others when the claim was made. */
  | 'contradicted'
  /** The result it had was for other inputs. */
  | 'stale'
  /** Nothing has a result for these inputs. */
  | 'missing'
  | 'pending'
  /** Nothing the repository permits can show it, or what ran can't count. */
  | 'unsupported'

export type CompletionWarning = {
  /** The item it is about. */
  item: string
  kind: CompletionWarningKind
  /** Evidence IDs of the agent's own statements, */
  reported: string[]
  /** of runs that were seen but give no verdict on the present inputs, */
  observed: string[]
  /** and of the run or CI result behind a verdict on them. */
  verified: string[]
}

export type CompletionUpdate = {
  item: string
  from: VerificationStatus
  to: VerificationStatus
  reason: string | null
  at: number
  evidence: string[]
}

/** How the one correction a request may get went. Nothing here says the work is verified. */
export type VerificationCorrection = {
  /** The operation it used; null when none was started. */
  operationId: string | null
  /** Corrections the same request may still get. */
  remaining: number
  outcome: VerificationCorrectionOutcome
  /** Why none was started, why one that was allowed didn't run, or which limit stopped it. */
  reason: string | null
}

export type VerificationCorrectionOutcome =
  /** Every check it was for passes on the final files, and no other one fails. */
  | 'passed'
  | 'failed'
  /** It ran, and the checks it was for have no pass on the final files. */
  | 'unconfirmed'
  /** By the person, or for the limit in `reason`. */
  | 'stopped'
  | 'not-started'
  /** Quirky allowed it and never heard whether it ran. It isn't sent again. */
  | 'unknown'
  /** None was started, for `reason`. */
  | 'withheld'
