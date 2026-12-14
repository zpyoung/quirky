// Reads which admission one relayed request claims to serve, per `quirky-spend-grant-v1`
// (`__fixtures__/spend-grant-v1.json`). A request carries either the whole set of headers or none
// of them; anything partial, repeated or malformed is refused, never guessed at.

import { randomUUID } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercuryAttempt, MercuryCallKind } from './mercury-spend-ledger'

export const MERCURY_SPEND_GRANT_CONTRACT = 'quirky-spend-grant-v1' as const

export const MERCURY_SPEND_HEADERS = {
  grant: 'x-quirky-spend-grant',
  session: 'x-quirky-session',
  admission: 'x-quirky-admission',
  call: 'x-quirky-call-id',
  attempt: 'x-quirky-attempt-id',
  kind: 'x-quirky-call-kind',
  parent: 'x-quirky-parent-call'
} as const

export const MERCURY_SPEND_GRANT_PATTERN = /^[A-Za-z0-9_-]{43}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OWNER_ID = /^[A-Za-z0-9_.:-]{1,256}$/
const CALL_KINDS: readonly MercuryCallKind[] = ['turn', 'compaction', 'delegate']

export type MercuryAttribution = Pick<
  MercuryAttempt,
  'grantToken' | 'sessionId' | 'admissionId' | 'callId' | 'attemptId' | 'callKind' | 'parentCallId'
>

export function readMercuryAttribution(
  headers: IncomingHttpHeaders
): MercuryAttribution | { refused: MercurySpendRefusal } {
  const read = (name: string): string | null | undefined => {
    const value = headers[name]
    if (value === undefined) {
      return null
    }
    return typeof value === 'string' ? value : undefined
  }
  const values = Object.fromEntries(
    Object.entries(MERCURY_SPEND_HEADERS).map(([field, name]) => [field, read(name)])
  )
  if (Object.values(values).some((value) => value === undefined)) {
    return { refused: 'attribution-mismatch' }
  }
  const present = Object.values(values).filter((value) => value !== null)
  if (present.length === 0) {
    // an owner without grants; the gate decides whether a turn you sent covers it
    const id = randomUUID()
    return {
      grantToken: null,
      sessionId: null,
      admissionId: null,
      callId: id,
      attemptId: id,
      callKind: 'turn',
      parentCallId: null
    }
  }
  const { grant, session, admission, call, attempt, kind, parent } = values
  if (grant === null || grant === undefined) {
    return { refused: 'grant-missing' }
  }
  if (!MERCURY_SPEND_GRANT_PATTERN.test(grant)) {
    return { refused: 'grant-unknown' }
  }
  const callKind = CALL_KINDS.find((known) => known === kind)
  if (!callKind) {
    return { refused: 'call-kind-invalid' }
  }
  if (
    !session ||
    !admission ||
    !call ||
    !attempt ||
    !OWNER_ID.test(session) ||
    !OWNER_ID.test(admission) ||
    !UUID.test(call) ||
    !UUID.test(attempt)
  ) {
    return { refused: 'attribution-mismatch' }
  }
  if (callKind === 'delegate' ? !parent || !UUID.test(parent) : parent !== null) {
    return { refused: 'parent-missing' }
  }
  return {
    grantToken: grant,
    sessionId: session,
    admissionId: admission,
    callId: call.toLowerCase(),
    attemptId: attempt.toLowerCase(),
    callKind,
    parentCallId: parent ? parent.toLowerCase() : null
  }
}
