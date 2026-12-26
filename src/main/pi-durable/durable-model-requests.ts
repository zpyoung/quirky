import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercuryProviderRoute, MercuryRouteCall } from '../mercury/mercury-messages-relay'
import { NO_REASONING } from '../mercury/mercury-provider-route'
import {
  MERCURY_SPEND_HEADERS,
  type MercuryAttribution
} from '../mercury/mercury-spend-attribution'
import type {
  MercuryAttemptRecord,
  MercuryCallKind,
  MercurySpendTrigger
} from '../mercury/mercury-spend-ledger'
import {
  piDurableSpendKey,
  type PiDurableModelAccess,
  type PiDurableModelProvider
} from './durable-model-access'
import { piDurableGrantBilling, type PiDurableApprovedModel } from './durable-model-approvals'
import {
  NOT_SENT,
  piDurableCallOutcome,
  spendingRefused,
  UNATTENDED_REFUSED,
  type PiDurableModelOutcome
} from './durable-model-outcome'
import type { PiDurableModelRequest } from './durable-worker-protocol'

const MODEL_REQUESTS_FILE = 'model-requests.jsonl'

type PiDurableModelAnswer =
  | { allowed: { url: string; headers: Record<string, string> } }
  | { refused: string }

/** One attempt the worker was given and has not used yet. */
type IssuedAttempt = {
  attribution: MercuryAttribution
  effort: string | null
  provider: string
  model: string
  kind: PiDurableModelRequest['kind']
  requests: readonly string[]
  claimed: boolean
  reported: boolean
  checks: number
  end: MercuryRouteCall['end'] | null
  servedModel: string | null
  snapshot: string
}

/** What one finished call spent, as the ledger now stands. Names and counts only. */
export type PiDurableModelCallFact = {
  attempt: string
  provider: string
  model: string
  kind: PiDurableModelRequest['kind']
  requests: readonly string[]
  end: MercuryRouteCall['end']
  servedModel: string | null
  spendRefused: boolean
  spent: {
    state: 'reserved' | 'uncertain' | 'settled'
    settledMicros: number | null
    costKind: 'priced' | 'flat' | 'unknown'
    usage: {
      inputTokens: number | null
      outputTokens: number | null
      cacheReadTokens: number | null
      cacheWriteTokens: number | null
    }
  } | null
}

/** The spend of one message's requests to one model. */
type Grant = { token: string; admission: string; lastTurnCall: string | null }

/**
 * Answers one worker's requests to call a model. Each attempt is resolved, authorized and recorded
 * here before the worker has anywhere to send it, and what it is given is good for that attempt
 * alone: the route takes each one once, and only as it was asked for.
 */
export class PiDurableModelRequests {
  private readonly personMessages = new Set<string>()
  private readonly routes = new Map<string, Promise<MercuryProviderRoute>>()
  private readonly grants = new Map<string, Grant>()
  private readonly issued = new Map<string, IssuedAttempt>()
  private provider: PiDurableModelProvider | null = null
  private readonly timers: NodeJS.Timeout[] = []
  private last: { attempt: string; outcome: PiDurableModelOutcome | null } | null = null
  private isClosed = false

  constructor(
    private readonly deps: {
      access: PiDurableModelAccess
      agent: string
      sessionId: string
      generation: string
      directory: string
      onAnswered: (used: { id: string; destination: string; servedModel: string | null }) => void
      onRecordFailed: (error: unknown) => void
      /** Observes a finished call; absent where nothing reads the record. Never throws into the relay. */
      onModelCall?: (fact: PiDurableModelCallFact) => void
      recheckDelayMs?: number
    }
  ) {}

  /** A person sent this message to the worker that now runs, so what it takes is theirs. */
  notePersonMessage(requestId: string): void {
    this.personMessages.add(requestId)
  }

  /** Why the run that has just failed did, when the host knows better than the worker. */
  failure(): PiDurableModelOutcome | null {
    return this.last?.outcome ?? null
  }

  async answer(request: PiDurableModelRequest): Promise<PiDurableModelAnswer> {
    const attempt = randomUUID()
    const id = `${request.provider}/${request.model}`
    const { access, agent } = this.deps
    // A person who writes into a run that others started, or a restart resumed, asks it to go on.
    const isPersons = request.requests.some((message) => this.personMessages.has(message))
    const trigger: MercurySpendTrigger = isPersons ? 'owner' : 'unattended'
    const asked = {
      event: 'asked',
      attempt,
      messages: request.requests,
      kind: request.kind,
      trigger,
      selected: {
        provider: request.provider,
        model: request.model,
        effort: request.effort ?? null
      }
    }
    const refuse = (outcome: PiDurableModelOutcome): PiDurableModelAnswer => {
      this.last = { attempt, outcome }
      this.record({ ...asked, refused: outcome.kind })
      return { refused: outcome.kind }
    }
    const resolved = access.approvals.resolve(agent, id, request.effort ?? null)
    if ('outcome' in resolved) {
      return refuse(resolved.outcome)
    }
    const { approved } = resolved
    try {
      const { ledger } = this.openProvider()
      if (trigger === 'unattended' && !ledger.controls(piDurableSpendKey(agent)).unattended) {
        return refuse(UNATTENDED_REFUSED)
      }
      const route = await this.route(id, approved)
      const grant = this.grant(request.requests[0] ?? 'resumed', id, approved, trigger, route)
      if ('refused' in grant) {
        return refuse(spendingRefused(grant.refused, id))
      }
      const attribution = this.attribute(request.kind, attempt, grant)
      this.last = { attempt, outcome: NOT_SENT }
      this.record({
        ...asked,
        limits: {
          contextWindow: approved.contextWindow,
          maxOutputTokens: approved.maxOutputTokens,
          spending: ledger
            .totals(piDurableSpendKey(agent))
            .map(({ period, limitMicros }) => ({ period, limitMicros }))
        }
      })
      this.issued.set(attempt, {
        attribution,
        effort: request.effort ?? null,
        provider: request.provider,
        model: request.model,
        kind: request.kind,
        requests: request.requests,
        claimed: false,
        reported: false,
        checks: 0,
        end: null,
        servedModel: null,
        snapshot: ''
      })
      const headers = this.headers(attribution, approved, route)
      return { allowed: { url: route.baseUrl, headers } }
    } catch (error) {
      this.deps.onRecordFailed(error)
      return refuse(spendingRefused('ledger-unavailable', id))
    }
  }

  async close(): Promise<void> {
    this.isClosed = true
    this.issued.clear()
    for (const timer of this.timers.splice(0)) {
      clearTimeout(timer)
    }
    const routes = await Promise.allSettled(this.routes.values())
    routes.forEach((route) => route.status === 'fulfilled' && route.value.revoke())
    this.routes.clear()
    if (this.provider) {
      await this.deps.access.closeProvider(this.provider)
      this.provider = null
    }
  }

  private openProvider(): PiDurableModelProvider {
    if (this.isClosed) {
      throw new Error('The worker that asked has ended')
    }
    this.provider ??= this.deps.access.openProvider()
    return this.provider
  }

  /** One route for each approval, so a key that is replaced or removed ends what it was used for. */
  private route(id: string, approved: PiDurableApprovedModel): Promise<MercuryProviderRoute> {
    const { access, agent } = this.deps
    const { credentialRef, connection, efforts, maxOutputTokens } = approved
    const holds = () => access.approvals.find(agent, id)?.credentialRef === credentialRef
    const known = this.routes.get(credentialRef)
    if (known) {
      return known
    }
    const route = this.openProvider().relay.issue({
      profileKey: piDurableSpendKey(agent),
      credentialRef,
      connection,
      bounds: { efforts, maxOutputTokens },
      admit: () =>
        holds()
          ? { model: connection.model }
          : { status: 403, message: 'The approval of this model changed.' },
      claimAttempt: (used, effort) => this.claim(used, effort),
      authorizeUpstream: async () => access.approvals.authorize(approved),
      onCallEnded: (call) => this.ended(id, call)
    })
    this.routes.set(credentialRef, route)
    return route
  }

  private grant(
    message: string,
    id: string,
    approved: PiDurableApprovedModel,
    trigger: MercurySpendTrigger,
    route: MercuryProviderRoute
  ): Grant | { refused: MercurySpendRefusal } {
    const key = JSON.stringify([message, id, trigger, route.launchId])
    const known = this.grants.get(key)
    if (known) {
      return known
    }
    const { agent, sessionId, generation } = this.deps
    const { connection } = approved
    const billing = piDurableGrantBilling(connection)
    const minted = this.openProvider().ledger.mintGrant({
      profileKey: piDurableSpendKey(agent),
      launchId: route.launchId,
      actor: agent,
      role: 'agent',
      trigger,
      sessionId,
      submissionId: `${generation}:${key}`,
      assignmentId: null,
      parentGrantHash: null,
      capMicros: null,
      model: connection.model,
      provider: connection.provider,
      ...(billing ? { billing } : {})
    })
    if ('refused' in minted) {
      return minted
    }
    const grant = { token: minted.token, admission: randomUUID(), lastTurnCall: null }
    this.grants.set(key, grant)
    return grant
  }

  private claim(used: MercuryAttribution, effort: string | null): MercurySpendRefusal | null {
    const issued = this.issued.get(used.attemptId)
    if (!issued || issued.claimed) {
      return 'attempt-reused'
    }
    issued.claimed = true
    // A provider that takes no effort is sent none, which is what `actual` then records.
    const isEffortAsAsked = effort === null || effort === NO_REASONING || effort === issued.effort
    return isEffortAsAsked && isDeepStrictEqual(used, issued.attribution)
      ? null
      : 'attribution-mismatch'
  }

  private attribute(
    kind: PiDurableModelRequest['kind'],
    attemptId: string,
    grant: Grant
  ): MercuryAttribution {
    const call = randomUUID()
    // A child that a new worker resumes has no parent call under this worker's grant.
    const parent = kind === 'delegate' ? grant.lastTurnCall : null
    const counted: MercuryCallKind = kind === 'delegate' && !parent ? 'turn' : kind
    if (counted === 'turn') {
      grant.lastTurnCall = call
    }
    return {
      grantToken: grant.token,
      sessionId: this.deps.sessionId,
      admissionId: grant.admission,
      callId: call,
      attemptId,
      callKind: counted,
      parentCallId: parent
    }
  }

  private headers(
    attribution: MercuryAttribution,
    { connection }: PiDurableApprovedModel,
    route: MercuryProviderRoute
  ): Record<string, string> {
    const { grantToken, sessionId, admissionId, callId, attemptId, callKind, parentCallId } =
      attribution
    const sent = {
      [MERCURY_SPEND_HEADERS.grant]: grantToken,
      [MERCURY_SPEND_HEADERS.session]: sessionId,
      [MERCURY_SPEND_HEADERS.admission]: admissionId,
      [MERCURY_SPEND_HEADERS.call]: callId,
      [MERCURY_SPEND_HEADERS.attempt]: attemptId,
      [MERCURY_SPEND_HEADERS.kind]: callKind,
      [MERCURY_SPEND_HEADERS.parent]: parentCallId
    }
    return {
      ...(connection.protocol === 'messages'
        ? { 'x-api-key': route.token }
        : { authorization: `Bearer ${route.token}` }),
      ...Object.fromEntries(
        Object.entries(sent).flatMap(([name, value]) => (value === null ? [] : [[name, value]]))
      )
    }
  }

  /** The relay reports a call from a stream callback, where a throw would end the app. */
  private spent(attempt: string): MercuryAttemptRecord | null {
    try {
      return this.provider?.ledger.attempt(attempt) ?? null
    } catch (error) {
      this.deps.onRecordFailed(error)
      return null
    }
  }

  private ended(id: string, call: Readonly<MercuryRouteCall>): void {
    const { attemptId: attempt } = call
    const outcome = piDurableCallOutcome(call, id)
    // Two conversations may call at once; the last one asked is the one a run waits on.
    if (this.last?.attempt === attempt) {
      this.last.outcome = outcome
    }
    // A refused repeat has the id of the attempt that was charged, and spent nothing itself.
    const spent = call.spendRefusal ? null : this.spent(attempt)
    this.record({
      event: 'ended',
      attempt,
      end: call.end,
      status: call.status,
      actual: {
        destination: call.destination,
        model: call.servedModel,
        effort: call.effort,
        maxOutputTokens: call.maxOutputTokens
      },
      ...(spent
        ? {
            price: {
              source:
                spent.costKind === 'flat'
                  ? 'flat'
                  : spent.hasOwnRates
                    ? 'your-rates'
                    : 'price-book',
              ...(spent.costKind === 'flat' || spent.hasOwnRates
                ? {}
                : { version: spent.priceVersion })
            },
            spend: {
              state: spent.state,
              reservedMicros: spent.reservedMicros,
              settledMicros: spent.settledMicros,
              usage: spent.usage
            }
          }
        : {}),
      outcome: outcome?.kind ?? null
    })
    const issuedInfo = this.issued.get(attempt)
    if (issuedInfo) {
      issuedInfo.end = call.end
      issuedInfo.servedModel = call.servedModel
      issuedInfo.reported = true
      const factSpent = factSpentOf(spent)
      issuedInfo.snapshot = snapshotOf(factSpent)
      this.reportCall(attempt, issuedInfo, factSpent, call.spendRefusal !== null)
      if (factSpent && factSpent.state !== 'settled' && this.deps.onModelCall) {
        this.scheduleRecheck(attempt)
      } else {
        this.issued.delete(attempt)
      }
    }
    if (call.end === 'answered' && call.destination) {
      this.deps.onAnswered({ id, destination: call.destination, servedModel: call.servedModel })
    }
  }

  private reportCall(
    attempt: string,
    info: IssuedAttempt,
    spent: PiDurableModelCallFact['spent'],
    spendRefused: boolean
  ): void {
    if (!this.deps.onModelCall) {
      return
    }
    try {
      this.deps.onModelCall({
        attempt,
        provider: info.provider,
        model: info.model,
        kind: info.kind,
        requests: info.requests,
        end: info.end ?? 'cut',
        servedModel: info.servedModel,
        spendRefused,
        spent
      })
    } catch (error) {
      this.deps.onRecordFailed(error)
    }
  }

  private scheduleRecheck(attempt: string): void {
    const info = this.issued.get(attempt)
    if (!info || info.checks >= 4) {
      this.issued.delete(attempt)
      return
    }
    const factor = [1, 5, 30, 120][info.checks] ?? 120
    info.checks += 1
    const timer = setTimeout(
      () => this.recheck(attempt),
      (this.deps.recheckDelayMs ?? 1000) * factor
    )
    timer.unref()
    this.timers.push(timer)
  }

  private recheck(attempt: string): void {
    if (this.isClosed) {
      return
    }
    const info = this.issued.get(attempt)
    if (!info || !info.reported) {
      return
    }
    const spent = factSpentOf(this.spent(attempt))
    if (spent === null) {
      this.issued.delete(attempt)
      return
    }
    if (snapshotOf(spent) === info.snapshot) {
      this.scheduleRecheck(attempt)
      return
    }
    info.snapshot = snapshotOf(spent)
    this.reportCall(attempt, info, spent, false)
    if (spent.state === 'settled') {
      this.issued.delete(attempt)
    } else {
      this.scheduleRecheck(attempt)
    }
  }

  /** Beside the conversation it belongs to. Names, counts and amounts: no prompt, answer or token. */
  private record(entry: Record<string, unknown>): void {
    try {
      appendFileSync(
        join(this.deps.directory, MODEL_REQUESTS_FILE),
        `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
        { mode: 0o600 }
      )
    } catch (error) {
      this.deps.onRecordFailed(error)
    }
  }
}

function factSpentOf(spent: MercuryAttemptRecord | null): PiDurableModelCallFact['spent'] {
  return spent === null
    ? null
    : {
        state: spent.state,
        settledMicros: spent.settledMicros,
        costKind: spent.costKind,
        usage: spent.usage
      }
}

function snapshotOf(spent: PiDurableModelCallFact['spent']): string {
  return JSON.stringify(spent)
}
