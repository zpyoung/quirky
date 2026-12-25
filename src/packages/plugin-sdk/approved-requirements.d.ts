export type ObjectiveRequirementsStatus = {
  /** `not-tracked`: the objective runs without requirements. Only `approved` has any to read. */
  status: 'not-tracked' | 'unsupported' | 'unreadable' | 'awaiting-approval' | 'approved'
  unsupportedReason?: 'contract-version' | 'read-only-storage'
  revision: number | null
  sourceDigest: string | null
  /** A newer proposal waits for the owner. What it says is never sent. */
  changePending: boolean
  /** The brief or plan the objective was enrolled with changed since the approval. */
  sourceChanged: boolean
}

export type RequirementObjective = ObjectiveRequirementsStatus & {
  objectiveId: string
  /** Null when its worktree was removed. */
  workspaceId: string | null
  ended: boolean
}

export type ApprovedRequirement = {
  id: string
  kind: 'deliver' | 'preserve'
  required: boolean
  /** Changes with the approved wording, not with its position in the source. */
  digest: string
  text: string
  /** Where `text` starts in the whole requirement, in UTF-16 code units. */
  offset: number
  /** The text continues on the next page, at the start of its first requirement. */
  more: boolean
  verificationWording: string | null
  source: {
    kind: 'brief' | 'imported-plan' | 'resource' | 'scenario' | 'owner'
    /** Null when the name is free text or a path on the host. */
    sourceId: string | null
    revision: string | null
    range: { startLine: number; endLine: number } | null
    digest: string
    itemDigest: string
  }
}

export type RequirementVerdict = {
  id: string
  /** The approved wording this verdict is about. */
  digest: string
  required: boolean
  /** Whether a task of the active plan covers it, which never shows that the task did it. Null without a plan. */
  planned: 'planned' | 'outdated' | 'uncovered' | null
  /** What an independent review shows about the files as they were at `asOfMs`. */
  verdict: 'met' | 'partial' | 'missing' | 'unverified'
  /** What the review behind `evidenceId` said, kept after it stops counting. */
  recorded: 'met' | 'partial' | 'missing' | 'unverified' | null
  /** The files changed during that review, so it covers no version of them. */
  late: boolean
  applicability: 'applies' | 'stale' | 'unavailable' | 'not-certifying'
  /** The verifier's codes for why, such as `input_changed`. There can be new ones. */
  reasons: string[]
  /** The files that count for it, as they were at `asOfMs`. Null when nobody read them. */
  inputDigest: string | null
  /** Names the review. Heimdall shows what it was based on. */
  evidenceId: string | null
  tested: {
    inputDigest: string | null
    testDigest: string | null
    /** The gates and the reviewer's instructions. */
    verifierDigest: string | null
    environment: string | null
    observedAtMs: number
  } | null
}

export type EarlierRequirementReview = {
  evidenceId: string
  recorded: 'met' | 'partial' | 'missing' | 'unverified'
  late: boolean
  /** False when it was about an earlier wording. */
  aboutCurrentText: boolean
  observedAtMs: number
}

/** Heimdall isn't running on this host. That never means there are no objectives. */
export type RequirementsUnavailable = { state: 'unavailable' }

/** The requirements an owner approved for the objectives of a project. */
export type ApprovedRequirementsContext = {
  /** Newest first, at most 100 on a page. */
  list(input: {
    projectKey: string
    cursor?: string
  }): Promise<
    | { state: 'ok'; objectives: RequirementObjective[]; cursor: string | null }
    | RequirementsUnavailable
  >
  /** The approved revision, or an earlier one. An answer is at most 48 KiB. */
  read(input: {
    projectKey: string
    objectiveId: string
    revision?: number
    cursor?: string
  }): Promise<
    | (ObjectiveRequirementsStatus & {
        state: 'ok'
        objectiveId: string
        /** False when a newer revision is approved now. Start again without the cursor. */
        current: boolean
        requirements: ApprovedRequirement[]
        cursor: string | null
      })
    | RequirementsUnavailable
  >
  /**
   * What Heimdall's own verifier says about the workspace now. Needs `approvedRequirements.verdicts@1`.
   * It hashes the workspace, so an answer can take 12 seconds.
   */
  verdicts(input: {
    projectKey: string
    objectiveId: string
    /** Only this one, with its earlier reviews. */
    requirementId?: string
  }): Promise<
    | (ObjectiveRequirementsStatus & {
        state: 'ok'
        objectiveId: string
        /** The workspace the verdicts are about. Null when its worktree was removed. */
        workspaceId: string | null
        /** When reading the files began. */
        asOfMs: number
        /** `not_needed`: no review was ever recorded. After `timed_out` or `failed` nobody knows what applies. */
        workspaceRead: 'yes' | 'not_needed' | 'timed_out' | 'failed'
        requirements: RequirementVerdict[]
        /** At most 10, newest first. Only with a `requirementId`. */
        history?: { entries: EarlierRequirementReview[]; earlierOmitted: number }
      })
    | RequirementsUnavailable
  >
}
