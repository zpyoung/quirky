import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { isSameModel, millisecondsOf } from '../reviews/chat-review'
import { bindingDigestOf, bindingProblems, type MeasuredBinding } from './measured-approval'
import { trialEnforcesLimits } from './measured-guarantees'
import type { LaunchReply, TrialLauncher, TrialProgress, TrialSend } from './trial-ports'
import type { PlannedTrial } from './trial-schedule'

export type MeasuredHosts = Pick<
  Context['sessions'],
  'startChat' | 'readChat' | 'stop' | 'receipt' | 'accessSupport'
>

/** What the step layer owes the launcher: a disposable workspace, and the trial's own record. */
export type MeasuredLauncherDeps = {
  hosts: MeasuredHosts
  contracts: Readonly<Record<string, number>>
  projectKey: string
  binding: MeasuredBinding
  /**
   * The binding as it stands at dispatch, reloaded by the step layer. Null when it was revoked
   * or is draining: a captured snapshot alone must never start a chat after disable.
   */
  liveBinding(): Promise<MeasuredBinding | null>
  now?: () => number
  /** Materializes only the participant inputs, in a fresh host folder for this send. Idempotent. */
  materialize(
    trial: PlannedTrial,
    sendOperationId: string
  ): Promise<{ hostWorkspaceId: string; prompt: string }>
  /** Records the session a start or a lookup found, before anything else happens to it. */
  noteSession(
    sendOperationId: string,
    note: { sessionId: string; model: string | null; problem: string | null }
  ): Promise<void>
  /** Seals an ended session's change into its recording, once. Best-effort from `observe`. */
  seal(reference: string): Promise<void>
  /**
   * Resolves a send this start is refusing after materializing: a row whose session provably
   * never started is closed as never-sent; a genuinely unknown send stays open for its receipt.
   */
  abandon(sendOperationId: string): Promise<void>
}

/** Refusals after which this send can never start: retrying would only wait out the reservation. */
const PERMANENT_REFUSALS = new Set([
  'scope_denied',
  'limit_unsupported',
  'model_unpriced',
  'access_unsupported',
  'chat_unsupported',
  'agent_unavailable'
])

/** Materialize failures that retrying cannot fix for this send. */
const PERMANENT_MATERIALIZE = new Set([
  'case_withdrawn',
  'workspace_closed',
  'measured_workspace_unhosted',
  'measured_prompt_too_large'
])

/** The stop of a send has its own operation ID, derived so its repeats are the same stop. */
export const measuredStopOperationId = (sendOperationId: string): string =>
  `measured-stop-${canonicalDigest('measured-stop', sendOperationId).slice(0, 40)}`

const refused = (reason: DecisionReason, isUnavailable: boolean): LaunchReply => ({
  status: 'not-started',
  reason,
  isUnavailable
})

/**
 * The production trial launcher: one isolated chat per send, in a disposable copy of the case,
 * held to the binding's spend and time by the host's own limits. It starts nothing while the
 * probed guarantees or the binding do not hold at dispatch, and it never retries an unrestricted session:
 * `isolation` is part of every start, and a host that will not isolate refuses before dispatch.
 */
export function measuredLauncher(deps: MeasuredLauncherDeps): TrialLauncher {
  const { hosts, contracts, projectKey, binding } = deps
  const now = deps.now ?? Date.now
  return {
    nature: 'measured',
    enforcesLimits: trialEnforcesLimits(binding.support),
    async start(send: TrialSend): Promise<LaunchReply> {
      const { operationId, trial } = send
      const abandon = (): Promise<void> => deps.abandon(operationId).catch(() => {})
      if (now() > send.expiresAt) {
        await abandon()
        return refused(decisionReason('measured_send_expired', operationId), false)
      }
      let made: Awaited<ReturnType<MeasuredLauncherDeps['materialize']>>
      try {
        made = await deps.materialize(trial, operationId)
      } catch (error) {
        console.error('Could not materialize a measured trial', operationId, error)
        const code =
          error instanceof DatasetProblem && PERMANENT_MATERIALIZE.has(error.reason)
            ? error.reason
            : null
        await abandon()
        return code
          ? refused(decisionReason(code, operationId), false)
          : refused(decisionReason('measured_materialize_failed', operationId), true)
      }
      // Materializing can take a while: the send, the approval and the host guarantees are all
      // re-verified at dispatch, immediately before the billable call, never only at probe time.
      if (now() > send.expiresAt) {
        await abandon()
        return refused(decisionReason('measured_send_expired', operationId), false)
      }
      const live = await deps.liveBinding().catch(() => null)
      if (!live) {
        await abandon()
        return refused(decisionReason('measured_binding_revoked', operationId), true)
      }
      const support = await hosts.accessSupport({ projectKey, agent: live.agent }).catch(() => null)
      if (support === null) {
        await abandon()
        return refused(decisionReason('measured_support_unknown', operationId), true)
      }
      // The probe itself is an async host call: the send can expire during it, and the binding
      // can be revoked or replaced during it. Re-read it now, after the probe, and dispatch only
      // under the exact approval this launcher was captured with.
      if (now() > send.expiresAt) {
        await abandon()
        return refused(decisionReason('measured_send_expired', operationId), false)
      }
      const liveNow = await deps.liveBinding().catch(() => null)
      if (!liveNow) {
        await abandon()
        return refused(decisionReason('measured_binding_revoked', operationId), true)
      }
      if (bindingDigestOf(liveNow) !== bindingDigestOf(binding)) {
        await abandon()
        return refused(decisionReason('measured_binding_changed', operationId), true)
      }
      const problems = bindingProblems(liveNow, { contracts, support }, send, now())
      if (problems.length > 0) {
        await abandon()
        return refused(problems[0], false)
      }
      const started = await hosts
        .startChat({
          operationId,
          projectKey,
          workspaceId: made.hostWorkspaceId,
          agent: liveNow.agent,
          model: liveNow.model,
          effort: liveNow.effort,
          prompt: made.prompt,
          limits: { costMicros: liveNow.costMicros, activeMs: liveNow.activeMs },
          isolation: 'no-personal-settings'
        })
        .catch((error: unknown) => {
          // The chat may have started: say so unknown, and let the receipt lookup find it.
          console.error('Could not tell whether a measured trial started', operationId, error)
          return null
        })
      if (started === null) {
        return { status: 'unknown' }
      }
      if (started.status === 'refused') {
        if (started.code === 'operation_reused') {
          return { status: 'unknown' }
        }
        await abandon()
        return refused(
          decisionReason(started.code, operationId),
          !PERMANENT_REFUSALS.has(started.code)
        )
      }
      const { sessionId, model, promptDelivered } = started
      const problem =
        model !== null && liveNow.model !== null && !isSameModel(liveNow.model, model)
          ? 'model_differs'
          : promptDelivered === false
            ? 'prompt_not_delivered'
            : null
      await deps
        .noteSession(operationId, { sessionId, model, problem })
        .catch((error: unknown) => console.error('Could not record a measured session', error))
      return { status: 'started', reference: sessionId }
    },
    async find(operationId: string): Promise<LaunchReply | { status: 'missing' }> {
      const receipt = await hosts.receipt({ projectKey, operationId }).catch(() => null)
      if (receipt === null) {
        return { status: 'unknown' }
      }
      if (receipt.state === 'missing') {
        return { status: 'missing' }
      }
      if (receipt.state !== 'started') {
        return { status: 'unknown' }
      }
      await deps
        .noteSession(operationId, { sessionId: receipt.sessionId, model: null, problem: null })
        .catch((error: unknown) => console.error('Could not record a measured session', error))
      return { status: 'started', reference: receipt.sessionId }
    },
    async observe(reference: string): Promise<TrialProgress> {
      const chat = await hosts.readChat({ projectKey, sessionId: reference }).catch(() => null)
      if (!chat || !chat.found) {
        return { status: 'unknown' }
      }
      const cost = chat.cost.micros === null ? null : { currency: 'USD', micros: chat.cost.micros }
      const startedAt = millisecondsOf(chat.startedAt) ?? now()
      const isWorking =
        chat.state === 'starting' ||
        chat.state === 'working' ||
        chat.state === 'waiting' ||
        chat.newestTurn?.outcome === 'running' ||
        (chat.state === 'idle' && chat.newestTurn === null)
      if (chat.state === 'unverifiable' || isWorking) {
        return chat.state === 'unverifiable'
          ? { status: 'unknown' }
          : { status: 'running', startedAt, cost }
      }
      const endedAt = millisecondsOf(chat.endedAt)
      const activeMs =
        endedAt === null ? null : Math.max(0, endedAt - (millisecondsOf(chat.startedAt) ?? endedAt))
      await deps.seal(reference).catch((error: unknown) => {
        console.error('Could not seal a measured trial', reference, error)
      })
      return {
        status: 'ended',
        cost,
        quality: chat.cost.quality,
        activeMs,
        isFinal: chat.cost.isComplete
      }
    },
    async stop(operationId: string, reference: string): Promise<{ ended: boolean }> {
      await hosts
        .stop({
          operationId: measuredStopOperationId(operationId),
          projectKey,
          sessionId: reference
        })
        .catch(() => null)
      const chat = await hosts.readChat({ projectKey, sessionId: reference }).catch(() => null)
      return { ended: chat !== null && chat.found && chat.agentEnded }
    }
  }
}
