import { randomUUID } from 'node:crypto'
import type {
  OwnerApprovalChangesParams,
  OwnerApprovalChangesResult,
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
  onWithdraw?(pluginKey: string, approvalId: string, correlationId: string): Promise<void> | void
}

export type OwnerApprovalMethod =
  | 'ownerApprovals.submit'
  | 'ownerApprovals.withdraw'
  | 'ownerApprovals.changes'

type PendingApproval = {
  pluginKey: string
  projectKey: string
  approvalId: string
  correlationId: string
  operationId: string
  resolved: boolean
}

/**
 * Host-owned broker for generic owner approval/decision requests with idempotent submission,
 * exactly-once resolution, withdrawal, and resumable cursor delivery.
 */
export class PluginOwnerApprovalBroker {
  private readonly byKey = new Map<string, PendingApproval>()
  private readonly byOp = new Map<string, PendingApproval>()
  private readonly resolutions: (OwnerApprovalResolution & { pluginKey: string; seq: number })[] =
    []
  private seq = 0

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  private corrKey(pluginKey: string, projectKey: string, correlationId: string): string {
    return `${pluginKey}::${projectKey}::${correlationId}`
  }

  private opKey(pluginKey: string, projectKey: string, operationId: string): string {
    return `${pluginKey}::${projectKey}::op::${operationId}`
  }

  async submit(
    pluginKey: string,
    params: OwnerApprovalSubmitParams,
    port?: OwnerApprovalsPort
  ): Promise<OwnerApprovalSubmitResult> {
    const existingByOp = this.byOp.get(this.opKey(pluginKey, params.projectKey, params.operationId))
    if (existingByOp) {
      return {
        status: 'already_submitted',
        approvalId: existingByOp.approvalId,
        correlationId: existingByOp.correlationId
      }
    }
    const ck = this.corrKey(pluginKey, params.projectKey, params.correlationId)
    const existingByCorr = this.byKey.get(ck)
    if (existingByCorr) {
      return {
        status: 'already_submitted',
        approvalId: existingByCorr.approvalId,
        correlationId: existingByCorr.correlationId
      }
    }
    const approvalId = `oa_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const record: PendingApproval = {
      pluginKey,
      projectKey: params.projectKey,
      approvalId,
      correlationId: params.correlationId,
      operationId: params.operationId,
      resolved: false
    }
    this.byKey.set(ck, record)
    this.byOp.set(this.opKey(pluginKey, params.projectKey, params.operationId), record)
    await port?.onSubmit?.(pluginKey, approvalId, params)
    return {
      status: 'pending',
      approvalId,
      correlationId: params.correlationId
    }
  }

  async withdraw(
    pluginKey: string,
    params: OwnerApprovalWithdrawParams,
    port?: OwnerApprovalsPort
  ): Promise<OwnerApprovalWithdrawResult> {
    const record = this.byKey.get(this.corrKey(pluginKey, params.projectKey, params.correlationId))
    if (!record || record.resolved) {
      return { withdrawn: false }
    }
    record.resolved = true
    this.appendResolution(record, 'withdrawn', null, null, 'plugin')
    await port?.onWithdraw?.(pluginKey, record.approvalId, record.correlationId)
    return { withdrawn: true }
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
    const record = this.byKey.get(
      this.corrKey(input.pluginKey, input.projectKey, input.correlationId)
    )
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
      input.optionId ?? null,
      input.text ?? null,
      input.actor
    )
    return { ok: true, resolution }
  }

  changes(pluginKey: string, params: OwnerApprovalChangesParams): OwnerApprovalChangesResult {
    const afterSeq = params.cursor ? Number.parseInt(params.cursor, 10) : 0
    const start = Number.isFinite(afterSeq) && afterSeq > 0 ? afterSeq : 0
    const limit = params.limit ?? 50
    const matching = this.resolutions.filter(
      (entry) =>
        entry.pluginKey === pluginKey && entry.projectKey === params.projectKey && entry.seq > start
    )
    const slice = matching.slice(0, limit)
    const items: OwnerApprovalResolution[] = slice.map(
      ({ pluginKey: _pk, seq: _seq, ...rest }) => rest
    )
    const last = slice.at(-1)
    return {
      items,
      cursor: last ? last.cursor : (params.cursor ?? null)
    }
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
      cursor: String(this.seq),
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
    return resolution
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
      if (!hasApprovalGrant(plugin, params.projectKey)) {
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
