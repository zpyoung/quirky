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
}
