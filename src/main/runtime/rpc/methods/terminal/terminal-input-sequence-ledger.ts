import { randomUUID } from 'node:crypto'
import type { QuirkyRuntimeService } from '../../../quirky-runtime'

// Only settled sessions are evictable: an eviction must never turn an in-flight duplicate into a fresh write.
export const TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_SESSIONS = 4096
const MAX_PENDING_INPUTS_PER_SESSION = 128
const MAX_PENDING_INPUT_BYTES = 8 * 1024 * 1024

/**
 * What one write did. `refused` proved nothing reached the terminal; `delivery-unknown` may have
 * written, so it is never retried (a duplicate keystroke can run a command twice).
 */
export type TerminalInputWriteOutcome = 'applied' | 'refused' | 'delivery-unknown'

/**
 * The cumulative reply for one frame: every sequence through `appliedSeq` is settled. `resend`
 * (a refusal or a gap) asks the client for everything after `appliedSeq` again, in order.
 */
export type TerminalInputAdmission = {
  kind: 'applied' | 'delivery-unknown' | 'resend'
  appliedSeq: number
}

// Why bounded: a duplicate older than every retained unknown outcome is answered as unknown too.
export const TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_UNKNOWN_SEQS = 256

type Session = {
  appliedSeq: number
  tail: Promise<void>
  pending: number
  // Why kept past the ack: that ack can die with its connection, and a duplicate must not read as applied.
  unknownSeqs: Set<number>
  unknownForgottenThrough: number
}

/**
 * Go-back-N receiver for client input sequences, per (PTY, client input session). It outlives any
 * one multiplex connection, so input replayed after an outage is written once even when the dead
 * connection's copy arrives too. Frames run one at a time in arrival order against the last
 * confirmed write, so nothing is ever written ahead of earlier input and no state blocks later input.
 */
export class TerminalInputSequenceLedger {
  // Why: published to clients; a PTY that outlives this ledger (runtime restart) gets a new id, so
  // clients drop input of unknown delivery instead of replaying it into a ledger that forgot it.
  readonly id = randomUUID()
  private readonly sessions = new Map<string, Session>()
  private readonly idleSessionKeys = new Set<string>()
  private pendingBytes = 0

  admit(
    ptyId: string,
    inputSessionId: string,
    seq: number,
    write: () => Promise<TerminalInputWriteOutcome>,
    byteLength = 0
  ): Promise<TerminalInputAdmission> {
    const key = `${ptyId}\u0000${inputSessionId}`
    let session = this.sessions.get(key)
    if (
      this.pendingBytes + byteLength > MAX_PENDING_INPUT_BYTES ||
      (session && session.pending >= MAX_PENDING_INPUTS_PER_SESSION)
    ) {
      return Promise.resolve({ kind: 'resend', appliedSeq: session?.appliedSeq ?? seq - 1 })
    }
    if (!session) {
      if (this.sessions.size >= TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_SESSIONS) {
        const oldest = this.idleSessionKeys.values().next()
        if (oldest.done) {
          return Promise.resolve({ kind: 'resend', appliedSeq: seq - 1 })
        }
        this.idleSessionKeys.delete(oldest.value)
        this.sessions.delete(oldest.value)
      }
      // An existing client may continue numbering input across PTY changes.
      session = {
        appliedSeq: seq - 1,
        tail: Promise.resolve(),
        pending: 0,
        unknownSeqs: new Set<number>(),
        unknownForgottenThrough: seq - 1
      }
      this.sessions.set(key, session)
    }
    this.idleSessionKeys.delete(key)
    session.pending += 1
    this.pendingBytes += byteLength
    const admittedSession = session
    const run = session.tail.then(async (): Promise<TerminalInputAdmission> => {
      if (seq <= session.appliedSeq) {
        // Why this seq, not the latest: the client settles each write from its own ack only.
        const unknown = session.unknownSeqs.has(seq) || seq <= session.unknownForgottenThrough
        return { kind: unknown ? 'delivery-unknown' : 'applied', appliedSeq: seq }
      }
      if (seq > session.appliedSeq + 1) {
        return { kind: 'resend', appliedSeq: session.appliedSeq }
      }
      let outcome: TerminalInputWriteOutcome
      try {
        outcome = await write()
      } catch {
        outcome = 'delivery-unknown'
      }
      if (outcome === 'refused') {
        return { kind: 'resend', appliedSeq: session.appliedSeq }
      }
      session.appliedSeq = seq
      if (outcome === 'delivery-unknown') {
        rememberUnknown(session, seq)
      }
      return { kind: outcome, appliedSeq: seq }
    })
    const settled = run.finally(() => {
      this.pendingBytes -= byteLength
      if (--admittedSession.pending === 0) {
        this.idleSessionKeys.add(key)
      }
    })
    session.tail = settled.then(() => undefined)
    return settled
  }
}

function rememberUnknown(session: Session, seq: number): void {
  session.unknownSeqs.add(seq)
  if (session.unknownSeqs.size > TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_UNKNOWN_SEQS) {
    const oldest = session.unknownSeqs.values().next()
    if (!oldest.done) {
      session.unknownSeqs.delete(oldest.value)
      session.unknownForgottenThrough = oldest.value
    }
  }
}

const ledgers = new WeakMap<QuirkyRuntimeService, TerminalInputSequenceLedger>()

export function getTerminalInputSequenceLedger(
  runtime: QuirkyRuntimeService
): TerminalInputSequenceLedger {
  let ledger = ledgers.get(runtime)
  if (!ledger) {
    ledger = new TerminalInputSequenceLedger()
    ledgers.set(runtime, ledger)
  }
  return ledger
}
