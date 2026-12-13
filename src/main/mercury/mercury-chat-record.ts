// What Mercury's updates and resumes mean for a chat's durable record: which admissions ended,
// which prompts are open and on which owner, and where a resume leaves the stream. The record is
// the chat's in-memory authority, saved whole.

import {
  readMercuryPrompt,
  type MercuryChatUpdate,
  type MercuryCursor,
  type MercuryOpenPrompt
} from './mercury-chat-projection'
import type { MercuryStoredAdmission, MercuryStoredSession } from './mercury-session-store'

const MAX_EARLY_ENDINGS = 64

export type MercuryResumeSnapshot = {
  lastSequence: number
  replayEpoch: string
  prompts: MercuryOpenPrompt[]
  /** The saved cursor when the owner replays from it; null when only a fresh snapshot will do. */
  replayFrom: MercuryCursor | null
}

/** Reads a `session.resume` reply against the cursor it was asked from. */
export function readMercuryResume(
  snapshot: Record<string, unknown>,
  cursor: MercuryCursor | null
): MercuryResumeSnapshot {
  const lastSequence = Number.isSafeInteger(snapshot.last_sequence)
    ? Number(snapshot.last_sequence)
    : 0
  const replayEpoch = typeof snapshot.replay_epoch === 'string' ? snapshot.replay_epoch : null
  if (!replayEpoch) {
    throw new Error('Mercury resumed the session without a replay epoch.')
  }
  const prompts = (Array.isArray(snapshot.prompts) ? snapshot.prompts : [])
    .map((row) => readMercuryPrompt(row, null, null))
    .filter((prompt): prompt is MercuryOpenPrompt => prompt !== null)
  const replayFrom =
    snapshot.snapshot_required !== true &&
    cursor !== null &&
    cursor.replayEpoch === replayEpoch &&
    cursor.lastSequence <= lastSequence
      ? cursor
      : null
  return { lastSequence, replayEpoch, prompts, replayFrom }
}

/** Applies the durable meaning of projection updates to one chat's record. */
export class MercuryChatRecordKeeper {
  /** Turns the stream ended before their submit's receipt named them, by admission id. */
  private readonly earlyEndings = new Map<string, string>()

  constructor(
    private readonly record: MercuryStoredSession,
    private readonly now: () => number
  ) {}

  /** Records `updates`; answers whether the record, and so the chat's settlement, changed. */
  record(
    updates: readonly MercuryChatUpdate[],
    owner: { instanceId: string; authorityEpoch: number } | null
  ): boolean {
    let changed = false
    for (const update of updates) {
      if (update.kind === 'turn-ended') {
        this.ended(update.admissionId, update.outcome ?? update.state)
        changed = true
      } else if (update.kind === 'prompt-opened') {
        this.dropPrompt(update.prompt.promptId)
        if (owner) {
          this.record.prompts.push({
            promptId: update.prompt.promptId,
            kind: update.prompt.kind,
            admissionId: update.prompt.admissionId,
            executionGeneration: update.prompt.executionGeneration,
            ...owner
          })
        }
        changed = true
      } else if (update.kind === 'prompt-closed') {
        this.dropPrompt(update.promptId)
        changed = true
      }
    }
    return changed
  }

  /** A receipt named an admission the stream already ended: it ends now, with that outcome. */
  settleEarlyEnding(admission: MercuryStoredAdmission): void {
    const ended = admission.admissionId ? this.earlyEndings.get(admission.admissionId) : undefined
    if (ended !== undefined && admission.admissionId) {
      // a fast turn can finish on the stream before its submit is answered
      this.earlyEndings.delete(admission.admissionId)
      admission.state = 'terminal'
      admission.outcome = ended
    }
  }

  /** Keeps only the prompts the owner still offers. */
  keepOffered(prompts: readonly MercuryOpenPrompt[]): void {
    const offered = new Set(prompts.map((prompt) => prompt.promptId))
    this.record.prompts = this.record.prompts.filter((prompt) => offered.has(prompt.promptId))
  }

  private ended(admissionId: string, outcome: string): void {
    const admission = this.record.admissions.find((entry) => entry.admissionId === admissionId)
    if (!admission) {
      this.earlyEndings.set(admissionId, outcome)
      while (this.earlyEndings.size > MAX_EARLY_ENDINGS) {
        const oldest = this.earlyEndings.keys().next().value
        if (oldest === undefined) {
          break
        }
        this.earlyEndings.delete(oldest)
      }
      return
    }
    if (admission.state !== 'terminal') {
      admission.state = 'terminal'
      admission.outcome = outcome
      admission.updatedAt = this.now()
    }
  }

  private dropPrompt(promptId: string): void {
    this.record.prompts = this.record.prompts.filter((prompt) => prompt.promptId !== promptId)
  }
}
