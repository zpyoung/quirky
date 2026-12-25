// Keeps what an agent claimed by finishing its work beside what became of the checks since. It only
// joins facts: the check plan's judgement is read and never written.

import {
  CLAIM_LIST_LIMIT,
  type CompletionTrace,
  type CompletionUpdate,
  type VerificationChecklist,
  type VerificationItem,
  type VerificationStatus
} from '../../../shared/verification-checklist'
import type { ReadChatTurnTrace } from '../../trace-observation/chat-turn-trace'
import type { CheckPlanJournal } from './check-corrections'
import type { CheckPlanRecords } from './check-plan-records'
import { claimWarnings } from './claim-warnings'
import { saidBeside } from './checklist-revision'
import { claimedWork, type ClaimedWork } from './completion-claim'
import { journalAtTurnEnd } from './journal-at-turn-end'
import { FILES_MOVED_ON } from './workspace-check-input'

type CompletionClaimsDeps = {
  records: CheckPlanRecords
  /** Null when this host doesn't have the chat open. */
  journal: (sessionId: string) => CheckPlanJournal | null
  /** Absent where Observe doesn't exist, which reads as off. */
  trace?: ReadChatTurnTrace
  /** Judges the chat again, for a trace that was still on its way. */
  recheck: (sessionId: string) => void
  now?: () => number
  /** Tests drive this; production takes the default. */
  traceRetryMs?: number
}

/** Which turn a judgement is about, and the claims whose rows still say what becomes of them. */
export type JudgedMoment = { turnItemId: string; shownClaims: string[] }

const OFF: CompletionTrace = { state: 'off', evidence: [] }
const VERDICTS: ReadonlySet<VerificationStatus> = new Set(['passed', 'failed'])
const TRACE_RETRIES = 5
const TRACE_RETRY_MS = 2_000

export class CompletionClaims {
  /** How often the newest claim's trace was asked for again, by chat. */
  private readonly retries = new Map<string, { claim: string; count: number }>()

  constructor(private readonly deps: CompletionClaimsDeps) {}

  /** What the row of `turnItemId` says: `shown`, with the claim it stands against. `judged` holds
   *  what every item really says, which `shown` can hold back. */
  async follow(
    sessionId: string,
    judged: VerificationChecklist,
    shown: VerificationChecklist,
    { turnItemId, shownClaims }: JudgedMoment
  ): Promise<VerificationChecklist> {
    // A turn that adds nothing gets no row, so the claim that is shown can be older than the newest.
    const newest = this.deps.records.newestClaim(sessionId)
    for (const id of new Set([...shownClaims, ...(newest ? [newest.id] : [])])) {
      this.noteChanges(sessionId, id, judged)
    }
    const work = this.work(sessionId, turnItemId)
    if (!work) {
      return shown
    }
    this.deps.records.saveClaim(
      sessionId,
      {
        id: work.id,
        at: this.now(),
        input: judged.input,
        requirements: judged.requirements,
        reported: work.reported,
        standings: judged.items.map(({ id, status, reason }) => ({ item: id, status, reason }))
      },
      shownClaims
    )
    const said = await this.withWork(sessionId, work, shown)
    if (said.claim?.trace.state === 'incomplete') {
      this.askAgain(sessionId, work.id)
    }
    return said
  }

  /** The same for a reader that must not leave anything behind. */
  async read(sessionId: string, shown: VerificationChecklist): Promise<VerificationChecklist> {
    const work = this.work(sessionId, null)
    return work ? this.withWork(sessionId, work, shown) : shown
  }

  /** The row a later turn replaces, with what became of its checks until then. */
  replaced(sessionId: string, checklist: VerificationChecklist): VerificationChecklist {
    const { claim } = checklist
    return {
      ...checklist,
      ...(claim ? { claim: { ...claim, later: this.updates(sessionId, claim.id) } } : {}),
      superseded: true
    }
  }

  private work(sessionId: string, turnItemId: string | null): ClaimedWork | null {
    const journal = this.deps.journal(sessionId)
    const { records } = this.deps
    return (
      journal &&
      claimedWork(
        journalAtTurnEnd(journal, turnItemId),
        records.correctionIds(sessionId),
        records.localRunItems(sessionId)
      )
    )
  }

  private async withWork(
    sessionId: string,
    { id, turn, reported, observed }: ClaimedWork,
    shown: VerificationChecklist
  ): Promise<VerificationChecklist> {
    const trace = (await this.deps.trace?.(sessionId, turn)) ?? OFF
    return saidBeside(shown, {
      claim: {
        id,
        reported,
        observed,
        trace,
        warnings: claimWarnings(
          { id, reported, passedBefore: this.passedOnOtherFiles(sessionId, id, shown) },
          shown.items
        ),
        later: this.updates(sessionId, id)
      }
    })
  }

  /** What had passed when the claim was made, if the files aren't the ones it was made on any more. */
  private passedOnOtherFiles(
    sessionId: string,
    claimId: string,
    { input }: VerificationChecklist
  ): string[] {
    const made = this.deps.records.claim(sessionId, claimId)
    return made && (made.input.kind !== input.kind || made.input.id !== input.id)
      ? made.standings.flatMap(({ item, status }) => (status === 'passed' ? [item] : []))
      : []
  }

  private updates(sessionId: string, claimId: string): CompletionUpdate[] {
    return this.deps.records
      .claimUpdates(sessionId, claimId)
      .slice(-CLAIM_LIST_LIMIT)
      .map(({ input: _input, ...update }) => update)
  }

  /** A pass that went out of date, a late CI result or a recovery is added to the claim. */
  private noteChanges(sessionId: string, claimId: string, judged: VerificationChecklist): void {
    const { records } = this.deps
    const claim = records.claim(sessionId, claimId)
    if (!claim) {
      return
    }
    const standing = new Map(claim.standings.map(({ item, status }) => [item, status]))
    for (const { item, to } of records.claimUpdates(sessionId, claim.id)) {
      standing.set(item, to)
    }
    const changed = judged.items.flatMap((item: VerificationItem): CompletionUpdate[] => {
      const from = standing.get(item.id)
      // A run in between is no result, and neither are files that couldn't be read in time.
      return from === undefined ||
        from === item.status ||
        item.status === 'pending' ||
        item.reason === FILES_MOVED_ON
        ? []
        : [
            {
              item: item.id,
              from,
              to: item.status,
              reason: item.reason,
              at: this.now(),
              evidence: item.evidence.map(({ id }) => id)
            }
          ]
    })
    // Files that are back as the chat found them need no check, and the result was for other contents.
    const listed = new Set(judged.items.map(({ id }) => id))
    const gone = [...standing].flatMap(([item, from]): CompletionUpdate[] =>
      !VERDICTS.has(from) || judged.omitted > 0 || listed.has(item)
        ? []
        : [{ item, from, to: 'stale', reason: 'input_changed', at: this.now(), evidence: [] }]
    )
    records.addClaimUpdates(
      sessionId,
      claim.id,
      [...changed, ...gone].map((update) => ({ ...update, input: judged.input }))
    )
  }

  private askAgain(sessionId: string, claim: string): void {
    const known = this.retries.get(sessionId)
    const count = known?.claim === claim ? known.count + 1 : 1
    if (count > TRACE_RETRIES) {
      return
    }
    this.retries.set(sessionId, { claim, count })
    setTimeout(() => this.deps.recheck(sessionId), this.deps.traceRetryMs ?? TRACE_RETRY_MS).unref()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}
