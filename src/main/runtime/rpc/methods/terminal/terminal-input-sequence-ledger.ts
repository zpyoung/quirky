import { randomUUID } from 'node:crypto'
import type { QuirkyRuntimeService } from '../../../quirky-runtime'
import {
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_MAX_WAITERS,
  type TerminalInputSessionBinding
} from '../../../../../shared/terminal-ordered-input'

// Only settled sessions are evictable: an eviction must never turn an in-flight duplicate into a fresh write.
export const TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_SESSIONS = 4096
const MAX_PENDING_INPUTS_PER_SESSION = 128
const MAX_PENDING_INPUT_BYTES = 8 * 1024 * 1024
const MAX_PENDING_ORDERED_INPUTS = 512
const MAX_PENDING_ORDERED_INPUT_BYTES = 64 * 1024 * 1024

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

type StrictSession = {
  token: string
  binding: TerminalInputSessionBinding
  retired: boolean
  nextSeq: number
  pendingBytes: number
  receipts: Map<number, { fingerprint: string; promise: Promise<TerminalInputAdmission> }>
}

type Session = {
  appliedSeq: number
  tail: Promise<void>
  pending: number
  // Why kept past the ack: that ack can die with its connection, and a duplicate must not read as applied.
  unknownSeqs: Set<number>
  unknownForgottenThrough: number
  strict?: StrictSession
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
  private pendingStrict = 0
  private pendingStrictBytes = 0
  private readonly legacyPending = new Map<string, number>()

  trackLegacy<T>(ptyId: string, owner: string, send: () => Promise<T>): Promise<T> {
    const key = this.strictKey(ptyId, owner)
    this.legacyPending.set(key, (this.legacyPending.get(key) ?? 0) + 1)
    return Promise.resolve()
      .then(send)
      .finally(() => {
        const remaining = (this.legacyPending.get(key) ?? 1) - 1
        if (remaining === 0) {
          this.legacyPending.delete(key)
        } else {
          this.legacyPending.set(key, remaining)
        }
      })
  }

  hasPendingStrict(ptyId: string, owner: string): boolean {
    return (this.sessions.get(this.strictKey(ptyId, owner))?.pending ?? 0) > 0
  }

  openStrictSession(owner: string, binding: TerminalInputSessionBinding): string | null {
    const key = this.strictKey(binding.ptyId, owner)
    const previous = this.sessions.get(key)
    if (
      this.legacyPending.has(key) ||
      (previous ? previous.pending > 0 : !this.reserveSessionSlot())
    ) {
      return null
    }
    const token = randomUUID()
    this.sessions.set(key, {
      appliedSeq: 0,
      tail: Promise.resolve(),
      pending: 0,
      unknownSeqs: new Set(),
      unknownForgottenThrough: 0,
      strict: { token, binding, retired: false, nextSeq: 1, pendingBytes: 0, receipts: new Map() }
    })
    this.idleSessionKeys.delete(key)
    this.idleSessionKeys.add(key)
    return token
  }

  isStrictSessionCurrent(ptyId: string, owner: string, token: string): boolean {
    const strict = this.sessions.get(this.strictKey(ptyId, owner))?.strict
    return strict?.token === token && !strict.retired
  }

  admitStrict(args: {
    owner: string
    ptyId: string
    token: string
    seq: number
    bytes: number
    fingerprint: string
    assertBinding: (binding: TerminalInputSessionBinding) => void
    send: (binding: TerminalInputSessionBinding) => Promise<TerminalInputWriteOutcome>
  }): Promise<TerminalInputAdmission> {
    const key = this.strictKey(args.ptyId, args.owner)
    const session = this.sessions.get(key)
    const strict = session?.strict
    const refuse = (appliedSeq = 0): Promise<TerminalInputAdmission> =>
      Promise.resolve({ kind: 'resend', appliedSeq })
    if (!session || !strict || strict.token !== args.token) {
      return refuse()
    }
    try {
      args.assertBinding(strict.binding)
    } catch {
      strict.retired = true
      return refuse(session.appliedSeq)
    }
    const previous = strict.receipts.get(args.seq)
    if (previous && previous.fingerprint === args.fingerprint) {
      return previous.promise
    }
    if (
      strict.retired ||
      args.seq !== strict.nextSeq ||
      this.legacyPending.has(key) ||
      session.pending >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
      this.pendingStrict >= MAX_PENDING_ORDERED_INPUTS ||
      strict.pendingBytes + args.bytes > TERMINAL_ORDERED_INPUT_MAX_BYTES ||
      this.pendingStrictBytes + args.bytes > MAX_PENDING_ORDERED_INPUT_BYTES
    ) {
      strict.retired = true
      return refuse(session.appliedSeq)
    }
    strict.nextSeq += 1
    this.idleSessionKeys.delete(key)
    session.pending += 1
    strict.pendingBytes += args.bytes
    this.pendingStrict += 1
    this.pendingStrictBytes += args.bytes
    const run = session.tail.then(async (): Promise<TerminalInputAdmission> => {
      if (strict.retired) {
        return refuse(session.appliedSeq)
      }
      let outcome: TerminalInputWriteOutcome
      try {
        args.assertBinding(strict.binding)
        outcome = await args.send(strict.binding)
      } catch {
        outcome = 'delivery-unknown'
      }
      if (outcome !== 'applied') {
        strict.retired = true
      }
      if (outcome === 'refused') {
        return refuse(session.appliedSeq)
      }
      session.appliedSeq = args.seq
      return { kind: outcome, appliedSeq: args.seq }
    })
    const settled = run.finally(() => {
      strict.pendingBytes -= args.bytes
      this.pendingStrict -= 1
      this.pendingStrictBytes -= args.bytes
      if (--session.pending === 0) {
        this.idleSessionKeys.add(key)
      }
    })
    session.tail = settled.then(() => undefined)
    strict.receipts.set(args.seq, { fingerprint: args.fingerprint, promise: settled })
    if (strict.receipts.size > TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_UNKNOWN_SEQS) {
      const oldest = strict.receipts.keys().next()
      if (!oldest.done) {
        strict.receipts.delete(oldest.value)
      }
    }
    return settled
  }

  private strictKey(ptyId: string, owner: string): string {
    return `ordered\u0000${ptyId}\u0000${owner}`
  }

  private reserveSessionSlot(): boolean {
    if (this.sessions.size < TERMINAL_INPUT_SEQUENCE_LEDGER_MAX_SESSIONS) {
      return true
    }
    const oldest = this.idleSessionKeys.values().next()
    if (oldest.done) {
      return false
    }
    this.idleSessionKeys.delete(oldest.value)
    this.sessions.delete(oldest.value)
    return true
  }

  admit(
    ptyId: string,
    inputSessionId: string,
    seq: number,
    write: () => Promise<TerminalInputWriteOutcome>,
    byteLength = 0
  ): Promise<TerminalInputAdmission> {
    const key = `stream\u0000${ptyId}\u0000${inputSessionId}`
    let session = this.sessions.get(key)
    if (
      this.pendingBytes + byteLength > MAX_PENDING_INPUT_BYTES ||
      (session && session.pending >= MAX_PENDING_INPUTS_PER_SESSION)
    ) {
      return Promise.resolve({ kind: 'resend', appliedSeq: session?.appliedSeq ?? seq - 1 })
    }
    if (!session) {
      if (!this.reserveSessionSlot()) {
        return Promise.resolve({ kind: 'resend', appliedSeq: seq - 1 })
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
