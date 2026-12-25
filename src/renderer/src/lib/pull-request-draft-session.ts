import type {
  PullRequestDraftSnapshot,
  PullRequestFieldRevisions,
  PullRequestGenerationFields
} from '@/store/slices/pull-request-generation'

/** Holds only fields that were typed or generated, so untouched ones keep following their seed. */
type SessionPullRequestDraft = {
  worktreeId: string | null
  fields: Partial<PullRequestGenerationFields>
  revisions: Partial<PullRequestFieldRevisions>
}

const sessionDraftsByRecordKey = new Map<string, SessionPullRequestDraft>()

export function loadSessionPullRequestDraft(
  recordKey: string | null
): SessionPullRequestDraft | undefined {
  return recordKey ? sessionDraftsByRecordKey.get(recordKey) : undefined
}

export function saveSessionPullRequestDraftFields(
  recordKey: string | null,
  worktreeId: string | null,
  fields: Partial<PullRequestGenerationFields>,
  currentRevisions: PullRequestFieldRevisions
): void {
  if (!recordKey) {
    return
  }
  const saved = sessionDraftsByRecordKey.get(recordKey)
  const revisions = { ...saved?.revisions }
  for (const field of ['base', 'title', 'body', 'draft'] as const) {
    if (fields[field] !== undefined) {
      revisions[field] = currentRevisions[field]
    }
  }
  sessionDraftsByRecordKey.set(recordKey, {
    worktreeId,
    fields: { ...saved?.fields, ...fields },
    revisions
  })
}

export function overlaySessionPullRequestDraft(
  recordKey: string | null,
  seed: PullRequestDraftSnapshot
): PullRequestDraftSnapshot {
  const saved = loadSessionPullRequestDraft(recordKey)
  return {
    fields: { ...seed.fields, ...saved?.fields },
    revisions: { ...seed.revisions, ...saved?.revisions }
  }
}

export function clearSessionPullRequestDraft(recordKey: string | null): void {
  if (recordKey) {
    sessionDraftsByRecordKey.delete(recordKey)
  }
}

export function clearSessionPullRequestDraftsForWorktree(worktreeId: string): void {
  for (const [recordKey, draft] of sessionDraftsByRecordKey) {
    if (draft.worktreeId === worktreeId) {
      sessionDraftsByRecordKey.delete(recordKey)
    }
  }
}
