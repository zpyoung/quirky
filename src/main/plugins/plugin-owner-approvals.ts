import { createHash, randomUUID } from 'node:crypto'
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
  ownerApprovalChangesParams,
  ownerApprovalChangesResult,
  ownerApprovalSubmitParams,
  ownerApprovalSubmitResult,
  ownerApprovalWithdrawParams,
  ownerApprovalWithdrawResult
} from '../../shared/plugins/owner-approvals'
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

export const MAX_RETAINED_RESOLUTIONS_PER_PLUGIN = 500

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
  informational: boolean
  resolved: boolean
  slots: ReturnType<typeof approveRejectSlots>
}

type RetainedResolution = OwnerApprovalResolution & { pluginKey: string; seq: number }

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
 * restart a plugin resubmits what is still open, and a cursor from before reads from the start.
 * Each plugin keeps its newest `MAX_RETAINED_RESOLUTIONS_PER_PLUGIN` resolutions.
 */
export class PluginOwnerApprovalBroker {
  private readonly byKey = new Map<string, PendingApproval>()
  private readonly byOp = new Map<string, PendingApproval>()
  private resolutions: RetainedResolution[] = []
  private readonly epoch = randomUUID().slice(0, 8)
  private seq = 0

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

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
    const existing =
      this.byOp.get(opKey(pluginKey, params.projectKey, params.operationId)) ??
      this.byKey.get(corrKey(subject))
    if (existing) {
      return {
        status: 'already_submitted',
        approvalId: existing.approvalId,
        correlationId: existing.correlationId
      }
    }
    const record: PendingApproval = {
      ...subject,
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

  /** Resolves a pending owner approval exactly once (from desktop, paired phone, or test). */
  resolve(input: {
    pluginKey: string
    projectKey: string
    correlationId: string
    optionId?: string | null
    text?: string | null
    actor: string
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
      input.actor
    )
    return { ok: true, resolution }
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
    const slice = this.resolutions
      .filter(
        (entry) =>
          entry.pluginKey === pluginKey &&
          entry.projectKey === params.projectKey &&
          entry.seq > start
      )
      .slice(0, params.limit ?? 50)
    const items: OwnerApprovalResolution[] = slice.map(
      ({ pluginKey: _pk, seq: _seq, ...rest }) => rest
    )
    const last = slice.at(-1)
    return {
      items,
      cursor: last ? last.cursor : current ? (params.cursor ?? null) : null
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
    actor: string | null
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
      resolvedAt: this.nowMs()
    }
    this.resolutions.push({ ...resolution, pluginKey: record.pluginKey, seq: this.seq })
    this.prune(record.pluginKey)
    return resolution
  }

  private prune(pluginKey: string): void {
    const own = this.resolutions.filter((entry) => entry.pluginKey === pluginKey)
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
      return ownerApprovalChangesResult.parse(broker.changes(plugin.pluginKey, params))
    }
  }
}
