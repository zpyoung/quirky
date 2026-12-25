import { createHash, randomUUID } from 'node:crypto'
import type { PendingOwnerAnswer } from '../../shared/avatar/avatar-types'
import type {
  OwnerApprovalChangesParams,
  OwnerApprovalChangesResult,
  OwnerApprovalOption,
  OwnerApprovalResolution,
  OwnerApprovalSubmitParams,
  OwnerApprovalSubmitResult,
  OwnerApprovalWithdrawParams,
  OwnerApprovalWithdrawResult
} from '../../shared/plugins/owner-approvals'
import {
  ownerApprovalAcknowledgeParams,
  ownerApprovalAcknowledgeResult,
  ownerApprovalChangesParams,
  ownerApprovalChangesResult,
  ownerApprovalDeliveryChangesResult,
  ownerApprovalSubmitParams,
  ownerApprovalSubmitResult,
  ownerApprovalWithdrawParams,
  ownerApprovalWithdrawResult
} from '../../shared/plugins/owner-approvals'
import { createTimeOrderedId } from '../time-ordered-id'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export type OwnerApprovalsPort = {
  onSubmit?(
    pluginKey: string,
    approvalId: string,
    params: OwnerApprovalSubmitParams
  ): Promise<void> | void
  /** Resolves true when the owner still had something open under this correlation id. */
  onWithdraw?(
    pluginKey: string,
    approvalId: string,
    correlationId: string,
    projectKey: string
  ): Promise<boolean | void> | boolean | void
}

export type OwnerApprovalMethod =
  | 'ownerApprovals.submit'
  | 'ownerApprovals.withdraw'
  | 'ownerApprovals.changes'
  | 'ownerApprovals.acknowledge'

export const MAX_RETAINED_RESOLUTIONS_PER_PLUGIN = 500
export const MAX_PENDING_ANSWERS_PER_PLUGIN = 500

/** Where accepted answers are durable. Without one, the broker forgets them with the process. */
export type OwnerAnswerStore = {
  settle(
    deliveryIds: readonly string[],
    state: 'acknowledged' | 'read' | 'expired' | 'superseded'
  ): void
}

/**
 * A two-option question's options in the order shown as approve, then reject; null otherwise.
 * Every client version can answer such a question with those two ids.
 */
export function approveRejectSlots(
  options: readonly OwnerApprovalOption[]
): [OwnerApprovalOption, OwnerApprovalOption] | null {
  const [first, second] = options
  if (options.length !== 2 || !first || !second) {
    return null
  }
  return first.id === 'reject' || second.id === 'approve' ? [second, first] : [first, second]
}

function optionIdFor(record: PendingApproval, optionId: string): string {
  if (optionId !== 'approve' && optionId !== 'reject') {
    return optionId
  }
  return record.slots?.[optionId === 'approve' ? 0 : 1].id ?? optionId
}

type ApprovalSubject = { pluginKey: string; projectKey: string; correlationId: string }

type PendingApproval = ApprovalSubject & {
  approvalId: string
  operationId: string
  questionDigest: string
  optionsDigest: string
  informational: boolean
  resolved: boolean
  slots: ReturnType<typeof approveRejectSlots>
}

type RetainedResolution = OwnerApprovalResolution & {
  pluginKey: string
  seq: number
  deliveryId?: string
  /** Stored until the plugin confirms it, so it is never forgotten for room. */
  unconfirmed: boolean
}

function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** `optionsDigest` covers what an answer can choose; `questionDigest` adds the wording. */
function digestsOf({ question, options = [], floor }: OwnerApprovalSubmitParams) {
  const optionsDigest = digestOf([
    floor ?? null,
    options.map(({ id, label, description }) => [id, label, description ?? null])
  ])
  return { optionsDigest, questionDigest: digestOf([question, optionsDigest]) }
}

function corrKey({ pluginKey, projectKey, correlationId }: ApprovalSubject): string {
  return `${pluginKey}::${projectKey}::${correlationId}`
}

function opKey(pluginKey: string, projectKey: string, operationId: string): string {
  return `${pluginKey}::${projectKey}::op::${operationId}`
}

/** Stable across restarts, so a resubmitted approval keeps the id its plugin stored. */
function approvalIdOf(subject: ApprovalSubject): string {
  return `oa_${createHash('sha256').update(corrKey(subject)).digest('hex').slice(0, 16)}`
}

/**
 * Host-owned broker for generic owner approval/decision requests with idempotent submission,
 * exactly-once resolution, withdrawal, and resumable cursor delivery. It lives in memory: after a
 * restart a plugin resubmits what is still open, answers not yet confirmed are restored from the
 * answer store, and a cursor from before reads from the start. Each plugin keeps its newest
 * `MAX_RETAINED_RESOLUTIONS_PER_PLUGIN` resolutions, and every unconfirmed answer.
 */
export class PluginOwnerApprovalBroker {
  private readonly byKey = new Map<string, PendingApproval>()
  private readonly byOp = new Map<string, PendingApproval>()
  private resolutions: RetainedResolution[] = []
  private readonly epoch = randomUUID().slice(0, 8)
  private seq = 0
  private answers: OwnerAnswerStore | null = null

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  useAnswerStore(store: OwnerAnswerStore): void {
    this.answers = store
  }

  async submit(
    pluginKey: string,
    params: OwnerApprovalSubmitParams,
    port?: OwnerApprovalsPort
  ): Promise<OwnerApprovalSubmitResult> {
    const subject = {
      pluginKey,
      projectKey: params.projectKey,
      correlationId: params.correlationId
    }
    const digests = digestsOf(params)
    let existing =
      this.byOp.get(opKey(pluginKey, params.projectKey, params.operationId)) ??
      this.byKey.get(corrKey(subject))
    // an unconfirmed answer to other options has no authority over this question
    if (
      existing?.correlationId === params.correlationId &&
      existing.optionsDigest !== digests.optionsDigest &&
      this.dropAnswers(this.unconfirmedOf(existing), 'superseded') > 0
    ) {
      existing = undefined
    }
    if (existing) {
      return {
        status: 'already_submitted',
        approvalId: existing.approvalId,
        correlationId: existing.correlationId
      }
    }
    if (
      params.informational !== true &&
      this.resolutions.filter((entry) => entry.pluginKey === pluginKey && entry.unconfirmed)
        .length >= MAX_PENDING_ANSWERS_PER_PLUGIN
    ) {
      throw new Error('owner_approvals_backlog')
    }
    const record: PendingApproval = {
      ...subject,
      ...digests,
      approvalId: approvalIdOf(subject),
      operationId: params.operationId,
      informational: params.informational === true,
      resolved: false,
      slots: approveRejectSlots(params.options ?? [])
    }
    this.byKey.set(corrKey(subject), record)
    this.byOp.set(opKey(pluginKey, params.projectKey, params.operationId), record)
    try {
      await port?.onSubmit?.(pluginKey, record.approvalId, params)
    } catch (error) {
      // the owner never saw it, so a retry has to reach the owner again
      this.forget(record)
      throw error
    }
    return {
      status: 'pending',
      approvalId: record.approvalId,
      correlationId: params.correlationId
    }
  }

  async withdraw(
    pluginKey: string,
    params: OwnerApprovalWithdrawParams,
    port?: OwnerApprovalsPort
  ): Promise<OwnerApprovalWithdrawResult> {
    const subject = {
      pluginKey,
      projectKey: params.projectKey,
      correlationId: params.correlationId
    }
    const record = this.byKey.get(corrKey(subject))
    if (record?.resolved) {
      return { withdrawn: false }
    }
    if (record) {
      record.resolved = true
      this.appendResolution(record, 'withdrawn', null, null, 'plugin')
    }
    const ended = await port?.onWithdraw?.(
      pluginKey,
      approvalIdOf(subject),
      params.correlationId,
      params.projectKey
    )
    return { withdrawn: record !== undefined || ended === true }
  }

  /** `unknown` covers an approval submitted before this process started and not yet resubmitted. */
  status(subject: ApprovalSubject): 'pending' | 'resolved' | 'unknown' {
    const record = this.byKey.get(corrKey(subject))
    return record ? (record.resolved ? 'resolved' : 'pending') : 'unknown'
  }

  /** Whether the submission itself named this option id. */
  hasOption(subject: ApprovalSubject, optionId: string): boolean {
    return this.byKey.get(corrKey(subject))?.slots?.some(({ id }) => id === optionId) ?? false
  }

  /** What `resolve` will deliver, for the caller to store first. Null unless the approval is pending. */
  prepareAnswer(
    input: ApprovalSubject & { optionId?: string | null; text?: string | null; actor: string }
  ): PendingOwnerAnswer | null {
    const record = this.byKey.get(corrKey(input))
    if (!record || record.resolved) {
      return null
    }
    const decidedAt = this.nowMs()
    return {
      state: 'pending',
      deliveryId: createTimeOrderedId('oad_', decidedAt),
      operationId: record.operationId,
      questionDigest: record.questionDigest,
      optionsDigest: record.optionsDigest,
      optionId: input.optionId ? optionIdFor(record, input.optionId) : null,
      text: input.text ?? null,
      actor: input.actor,
      decidedAt
    }
  }

  /** Resolves a pending owner approval exactly once (from desktop, paired phone, or test). */
  resolve(input: {
    pluginKey: string
    projectKey: string
    correlationId: string
    optionId?: string | null
    text?: string | null
    actor: string
    /** The stored answer from `prepareAnswer`, kept until the plugin confirms it. */
    stored?: PendingOwnerAnswer
  }):
    | { ok: true; resolution: OwnerApprovalResolution }
    | { ok: false; reason: 'not_found' | 'already_resolved' } {
    const record = this.byKey.get(corrKey(input))
    if (!record) {
      return { ok: false, reason: 'not_found' }
    }
    if (record.resolved) {
      return { ok: false, reason: 'already_resolved' }
    }
    record.resolved = true
    const resolution = this.appendResolution(
      record,
      'answered',
      input.optionId ? optionIdFor(record, input.optionId) : null,
      input.text ?? null,
      input.actor,
      input.stored
    )
    return { ok: true, resolution }
  }

  /** Queues a stored answer again after a restart, under the delivery id it already had. */
  restore(subject: ApprovalSubject, stored: PendingOwnerAnswer): void {
    if (this.byKey.has(corrKey(subject))) {
      return
    }
    const { pluginKey, projectKey, correlationId } = subject
    const record: PendingApproval = {
      pluginKey,
      projectKey,
      correlationId,
      approvalId: approvalIdOf(subject),
      operationId: stored.operationId,
      questionDigest: stored.questionDigest,
      optionsDigest: stored.optionsDigest,
      informational: false,
      resolved: true,
      slots: null
    }
    this.byKey.set(corrKey(record), record)
    this.byOp.set(opKey(pluginKey, projectKey, record.operationId), record)
    this.appendResolution(record, 'answered', stored.optionId, stored.text, stored.actor, stored)
  }

  /** Ids of another plugin or project are ignored and not counted. */
  acknowledge(pluginKey: string, projectKey: string, deliveryIds: readonly string[]): number {
    const wanted = new Set(deliveryIds)
    return this.dropAnswers(
      this.resolutions.filter(
        (entry) =>
          entry.pluginKey === pluginKey &&
          entry.projectKey === projectKey &&
          entry.deliveryId !== undefined &&
          wanted.has(entry.deliveryId)
      ),
      'acknowledged'
    )
  }

  /** Whose accepted answers are still unconfirmed. */
  unconfirmedAnswerSubjects(): ApprovalSubject[] {
    return this.resolutions.filter((entry) => entry.unconfirmed)
  }

  /** Discards unconfirmed answers, so a plugin allowed again asks again. */
  expireAnswers(pluginKey: string, projectKey: string): void {
    this.dropAnswers(
      this.resolutions.filter(
        (entry) =>
          entry.unconfirmed && entry.pluginKey === pluginKey && entry.projectKey === projectKey
      ),
      'expired'
    )
  }

  private unconfirmedOf(subject: ApprovalSubject): RetainedResolution[] {
    return this.resolutions.filter(
      (entry) => entry.unconfirmed && corrKey(entry) === corrKey(subject)
    )
  }

  /** Writes the store first, so a failed write keeps the answer queued. */
  private dropAnswers(
    entries: readonly RetainedResolution[],
    state: 'acknowledged' | 'expired' | 'superseded'
  ): number {
    if (entries.length === 0) {
      return 0
    }
    this.answers?.settle(
      entries.flatMap((entry) => (entry.unconfirmed ? (entry.deliveryId ?? []) : [])),
      state
    )
    const dropped = new Set(entries)
    this.resolutions = this.resolutions.filter((entry) => !dropped.has(entry))
    for (const entry of entries) {
      const record = this.byKey.get(corrKey(entry))
      if (record?.resolved) {
        this.forget(record)
      }
    }
    return entries.length
  }

  pendingPluginKeys(): string[] {
    return [...this.byKey.values()].flatMap((record) => (record.resolved ? [] : record.pluginKey))
  }

  /** Expires a plugin's pending approvals when it stops being allowed to run. */
  expirePlugin(pluginKey: string): void {
    for (const record of this.byKey.values()) {
      if (record.pluginKey !== pluginKey || record.resolved) {
        continue
      }
      if (!record.informational) {
        this.appendResolution(record, 'expired', null, null, null)
      }
      this.forget(record)
    }
  }

  changes(pluginKey: string, params: OwnerApprovalChangesParams): OwnerApprovalChangesResult {
    const [epoch, seq] = (params.cursor ?? '').split('.')
    const current = epoch === this.epoch
    const start = current ? Number(seq) || 0 : 0
    const own = this.resolutions.filter(
      (entry) => entry.pluginKey === pluginKey && entry.projectKey === params.projectKey
    )
    // a plugin that cannot acknowledge shows it has an answer by reading past it
    if (!params.acknowledges) {
      this.markRead(own.filter((entry) => entry.unconfirmed && entry.seq <= start))
    }
    const slice = own.filter((entry) => entry.seq > start).slice(0, params.limit ?? 50)
    const items = slice.map(
      ({ pluginKey: _pk, seq: _seq, unconfirmed: _unconfirmed, deliveryId, ...rest }) => ({
        ...rest,
        ...(params.acknowledges && deliveryId ? { deliveryId } : {})
      })
    )
    const last = slice.at(-1)
    return {
      items,
      cursor: last ? last.cursor : current ? (params.cursor ?? null) : null,
      ...(params.acknowledges && params.cursor !== undefined && !current ? { reset: true } : {})
    }
  }

  private markRead(entries: readonly RetainedResolution[]): void {
    if (entries.length === 0) {
      return
    }
    this.answers?.settle(
      entries.flatMap((entry) => entry.deliveryId ?? []),
      'read'
    )
    for (const entry of entries) {
      entry.unconfirmed = false
    }
  }

  private forget(record: PendingApproval): void {
    this.byKey.delete(corrKey(record))
    this.byOp.delete(opKey(record.pluginKey, record.projectKey, record.operationId))
  }

  private appendResolution(
    record: PendingApproval,
    state: OwnerApprovalResolution['state'],
    optionId: string | null,
    text: string | null,
    actor: string | null,
    stored?: PendingOwnerAnswer
  ): OwnerApprovalResolution {
    this.seq += 1
    const resolution: OwnerApprovalResolution = {
      cursor: `${this.epoch}.${this.seq}`,
      approvalId: record.approvalId,
      correlationId: record.correlationId,
      projectKey: record.projectKey,
      state,
      optionId,
      text,
      actor,
      resolvedAt: stored?.decidedAt ?? this.nowMs()
    }
    const deliveryId =
      stored?.deliveryId ??
      (state === 'answered' ? createTimeOrderedId('oad_', resolution.resolvedAt) : undefined)
    this.resolutions.push({
      ...resolution,
      pluginKey: record.pluginKey,
      seq: this.seq,
      ...(deliveryId ? { deliveryId } : {}),
      unconfirmed: stored !== undefined
    })
    this.prune(record.pluginKey)
    return resolution
  }

  private prune(pluginKey: string): void {
    const own = this.resolutions.filter(
      (entry) => entry.pluginKey === pluginKey && !entry.unconfirmed
    )
    const excess = own.slice(0, Math.max(0, own.length - MAX_RETAINED_RESOLUTIONS_PER_PLUGIN))
    if (excess.length === 0) {
      return
    }
    for (const entry of excess) {
      const record = this.byKey.get(corrKey(entry))
      if (record?.resolved) {
        this.forget(record)
      }
    }
    const dropped = new Set(excess)
    this.resolutions = this.resolutions.filter((entry) => !dropped.has(entry))
  }
}

function hasApprovalGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.ownerApprovals === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'ownerApprovals:request') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    Boolean(plugin.projectScopes?.includes(projectKey))
  )
}

export async function dispatchScopedOwnerApproval(
  plugin: ValidDiscoveredPlugin,
  method: OwnerApprovalMethod,
  input: unknown,
  broker: PluginOwnerApprovalBroker,
  port: OwnerApprovalsPort | undefined,
  check: () => void
): Promise<unknown> {
  switch (method) {
    case 'ownerApprovals.submit': {
      const params = ownerApprovalSubmitParams.parse(input)
      if (
        !hasApprovalGrant(plugin, params.projectKey) ||
        (params.informational && plugin.manifest.requires?.['ownerApprovals.updates'] !== 1)
      ) {
        throw new Error('scope_denied')
      }
      const res = await broker.submit(plugin.pluginKey, params, port)
      check()
      return ownerApprovalSubmitResult.parse(res)
    }
    case 'ownerApprovals.withdraw': {
      const params = ownerApprovalWithdrawParams.parse(input)
      if (!hasApprovalGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await broker.withdraw(plugin.pluginKey, params, port)
      check()
      return ownerApprovalWithdrawResult.parse(res)
    }
    case 'ownerApprovals.changes': {
      const params = ownerApprovalChangesParams.parse(input)
      if (!hasApprovalGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const result = broker.changes(plugin.pluginKey, params)
      return params.acknowledges
        ? ownerApprovalDeliveryChangesResult.parse(result)
        : ownerApprovalChangesResult.parse(result)
    }
    case 'ownerApprovals.acknowledge': {
      const params = ownerApprovalAcknowledgeParams.parse(input)
      if (!hasApprovalGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      return ownerApprovalAcknowledgeResult.parse({
        acknowledged: broker.acknowledge(plugin.pluginKey, params.projectKey, params.deliveryIds)
      })
    }
  }
}
