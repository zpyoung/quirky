/** Durable single-writer session records and their operation ledger, as rows in the host's chat
 *  journal database. */

import { backfillAgentSessionPermissionModes } from './agent-session-permission-backfill'
import { agentSessionRefusalError } from '../../shared/agent-session-wire-refusals'
import { createAgentSessionConversationReceipts } from './agent-session-conversation-receipts'
import { pinAgentSessionRecordLaunchDirectory } from './agent-session-record-launch-directory'
import {
  agentSessionOperationKey,
  type AgentSessionOperationDecision,
  type AgentSessionOperationRow
} from '../../shared/agent-session-operation-ledger'
import {
  admitAgentSessionGlobalOperationInto,
  admitAgentSessionMutationOperation,
  evaluateAgentSessionMutationOperation,
  admitAgentSessionOperationInto,
  claimAgentSessionOperationInto,
  admitAndClaimAgentSessionOperationInto,
  type ClaimAfterAdmission,
  settleAgentSessionOperationInto,
  type AgentSessionMutationOperationAdmission,
  type AgentSessionOperationAdmission
} from './agent-session-operation-admission'
import {
  isAgentSessionClaimKeyVerifiable,
  retireAgentSessionClaimKey
} from './agent-session-claim-key-retention'
import type { AgentSessionOwnerProbe } from '../../shared/agent-session-lease-adjudication'
import type {
  AgentSessionProviderHandleLink,
  StructuredAgentId
} from '../../shared/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../shared/agent-session-account-home'
import {
  MAX_AGENT_SESSION_DORMANT_SEGMENTS,
  type AgentSessionDormantSegment,
  type AgentSessionPendingHandoff
} from '../../shared/agent-session-segment'
import { agentSessionLeaseIsReleased } from '../../shared/agent-session-lease-adjudication'
import {
  agentSessionScopeKey,
  type AgentSessionExecutionLocation,
  type AgentSessionOptionsReplacement,
  type AgentSessionRecord
} from '../../shared/agent-session-record'
import {
  commitAgentSessionProcessIdentity,
  evictAgentSessionOwner,
  proveAgentSessionOwner,
  type AgentSessionProcessIdentityCommit
} from './agent-session-lease-transitions'
import {
  settleFailedAgentSessionAcquisition,
  settleFailedAgentSessionPostAcquisitionAttachment,
  type AgentSessionFailedAcquisitionSettlement,
  type AgentSessionFailedPostAcquisitionAttachmentSettlement
} from './agent-session-acquisition-failure-settlement'
import {
  renewAgentSessionLeases,
  type AgentSessionLeaseRenewal
} from './agent-session-lease-renewal'
import {
  applyAgentSessionRestartProbes,
  collectAgentSessionRestartProbes,
  type AgentSessionRestartProbeArgs
} from './agent-session-restart-reconciliation'
import { replaceAgentSessionRecordOptions } from './agent-session-record-options'
import {
  commitAgentSessionReservation,
  type AgentSessionReserveRequest,
  type AgentSessionReserveResult
} from './agent-session-reservation-admission'
import { heldAgentSessionIds, type AgentSessionStoreState } from './agent-session-store-state'
import {
  agentSessionVisibleTabIndex,
  listVisibleAgentSessionIds,
  setAgentSessionTabVisibility,
  showAgentSessionTabs
} from './agent-session-tab-table'
import type { JournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database'
import type { JournalOperationReceipt } from '../native-chat/agent-session-journal/journal-row-writer'
import { agentSessionOperationOutcomeReceipt } from './agent-session-operation-receipt'
import { loadAgentSessionStoreRows } from './agent-session-record-rows'
import { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import { createAgentSessionFoundingStore } from './agent-session-founding-store'
import {
  compareAndSetAgentSessionRecordName,
  type CompareAndSetConversationName,
  setAgentSessionRecordConversationName
} from './agent-session-record-conversation-name'
import {
  applyAgentMentionHandleChoice,
  type AgentMentionHandleChoice
} from './agent-session-record-mention-handle'

export const AGENT_SESSION_LEASE_TTL_MS = 30_000,
  AGENT_SESSION_LEASE_RENEW_INTERVAL_MS = 10_000

export class AgentSessionRecordStore {
  private readonly deathEvidenceListeners = new Set<(sessionId: string) => void>()
  private readonly firstRecordListeners = new Set<() => void>()
  readonly conversationReceipts: ReturnType<typeof createAgentSessionConversationReceipts>

  private constructor(
    private readonly transactions: AgentSessionStoreTransactions,
    readonly hostId: string
  ) {
    this.founding = createAgentSessionFoundingStore(transactions, this.firstRecordListeners)
    this.conversationReceipts = createAgentSessionConversationReceipts(transactions)
  }

  /** Reads every structurally valid row, independently of which agents this host can start. */
  static open(args: {
    journalDatabase: JournalHostDatabase
    hostId: string
  }): AgentSessionRecordStore {
    const rows = loadAgentSessionStoreRows(args.journalDatabase.db)
    const transactions = new AgentSessionStoreTransactions(args.journalDatabase, rows, args.hostId)
    return new AgentSessionRecordStore(transactions, args.hostId)
  }

  private get state(): AgentSessionStoreState {
    return this.transactions.state
  }

  /** A newer Quirky wrote the database: every read answers, and every write is refused. */
  get readOnly(): boolean {
    return this.transactions.readOnly
  }

  backfillChatPermissionModes = (ranWithFullAccess: (provider: string) => boolean): Promise<void> =>
    backfillAgentSessionPermissionModes(this.transactions, ranWithFullAccess)

  getRecord = (sessionId: string): AgentSessionRecord | null =>
    this.state.records.get(sessionId) ?? null

  listRecords = (): AgentSessionRecord[] => [...this.state.records.values()]

  /** The runtimes this one replaced for a chat, as found at load; absent for a chat it began. */
  replacedRuntime = (sessionId: string) => this.transactions.replacedRuntimes.get(sessionId)

  /** Every chat this host holds a row for, readable or not. */
  listHeldSessionIds = (): string[] => heldAgentSessionIds(this.state)

  /** Whether this host has recorded a chat, readable or not. */
  holdsRecords = (): boolean => this.state.records.size > 0 || this.state.unreadableRecords.size > 0

  /** Removes the stopped chat's durable record, tab and journal in one transaction. */
  purgeConversation(sessionId: string): Promise<void> {
    const state = this.transactions.receipt((draft) => {
      const record = draft.records.get(sessionId)
      if (
        draft.unreadableRecords.has(sessionId) ||
        (record && !agentSessionLeaseIsReleased(record.lease))
      ) {
        throw new Error('The chat record cannot be purged until its owner is released.')
      }
      draft.records.delete(sessionId)
      draft.sessionTabs?.hide(sessionId)
    })
    return this.transactions.commitReceipt({
      write: (db) => {
        state.write(db)
        for (const table of [
          'journal_rows',
          'journal_sessions',
          'journal_repairs',
          'journal_imports',
          'journal_set_aside',
          'journal_rewind_undo',
          'queued_messages'
        ]) {
          db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId)
        }
      },
      committed: state.committed
    })
  }

  listVisibleSessionIds = (): string[] => listVisibleAgentSessionIds(this.state)

  getVisibleSessionTabIndex = (): { present: boolean; sessionIds: string[] } =>
    agentSessionVisibleTabIndex(this.state)

  /** The id of the chat tab showing this conversation, if one does. */
  getSessionTabId = (sessionId: string): string | null =>
    this.state.sessionTabs?.tabIdFor(sessionId) ?? null

  /**
   * Persist the user-visible tab reference separately from the rollback-sensitive profile tabs.
   * Showing keeps a tab the session already has; `tabId` puts a hidden one back under its old id.
   */
  setSessionTabVisibility(sessionId: string, visible: boolean, tabId?: string): Promise<void> {
    return this.transact((draft) => setAgentSessionTabVisibility(draft, sessionId, visible, tabId))
  }

  /** Shows each session that still has a record, in one write: an index written part way would
   *  read as complete at the next launch and drop the rest. */
  showSessionTabs(sessionIds: readonly string[]): Promise<void> {
    return this.transact((draft) => showAgentSessionTabs(draft, sessionIds))
  }

  listByScope(location: AgentSessionExecutionLocation): AgentSessionRecord[] {
    const scope = agentSessionScopeKey(location)
    return this.listRecords().filter((record) => agentSessionScopeKey(record.location) === scope)
  }

  /** Unfenced on purpose: the name is a durable note, so writing it never contends with the
   *  writer lease. `null` clears it. */
  setConversationName = (sessionId: string, name: string | null): Promise<AgentSessionRecord> =>
    this.mutate(sessionId, (record) =>
      setAgentSessionRecordConversationName(record, name, Date.now())
    )

  compareAndSetConversationName: CompareAndSetConversationName = (sessionId, name, expected) =>
    compareAndSetAgentSessionRecordName((apply) => this.mutate(sessionId, apply), name, expected)

  /** Unfenced like the name. One transaction reads every other record's handle and writes this
   *  one, so two assignments can never store the same handle. Null when no such record exists. */
  assignMentionHandle = (
    sessionId: string,
    choose: AgentMentionHandleChoice
  ): Promise<AgentSessionRecord | null> =>
    this.transact((draft) =>
      applyAgentMentionHandleChoice(draft.records, sessionId, choose, Date.now())
    )

  /** Unfenced like the name: it records where a launch ran and never contends with the lease. */
  pinLaunchDirectory = (sessionId: string, launchDirectory: string): Promise<AgentSessionRecord> =>
    this.mutate(sessionId, (record) =>
      pinAgentSessionRecordLaunchDirectory(record, launchDirectory, Date.now())
    )

  /** A record this build cannot validate: readable as present, never grantable as a writer. */
  isSessionUnreadable = (sessionId: string): boolean => this.state.unreadableRecords.has(sessionId)

  listOperationRows = (): AgentSessionOperationRow[] => [...this.state.operations.values()]

  getOperationRow = (callerKey: string, operationId: string): AgentSessionOperationRow | null =>
    this.state.operations.get(agentSessionOperationKey(callerKey, operationId)) ?? null

  isClaimKeyVerifiable = (keyId: string, now: number): boolean =>
    isAgentSessionClaimKeyVerifiable(this.state, keyId, now)

  reserveOwner = (request: AgentSessionReserveRequest): Promise<AgentSessionReserveResult> =>
    this.transact((draft) =>
      commitAgentSessionReservation(draft, request, AGENT_SESSION_LEASE_TTL_MS)
    )

  readonly founding: ReturnType<typeof createAgentSessionFoundingStore>

  commitProcessIdentity = (args: AgentSessionProcessIdentityCommit): Promise<AgentSessionRecord> =>
    this.mutate(args.sessionId, (record) => commitAgentSessionProcessIdentity({ ...args, record }))

  async proveOwner(args: {
    sessionId: string
    fence: number
    link?: AgentSessionProviderHandleLink
    now: number
    leaseTtlMs?: number
  }): Promise<AgentSessionRecord> {
    return this.mutate(args.sessionId, (record) =>
      proveAgentSessionOwner({
        record,
        fence: args.fence,
        ...(args.link ? { link: args.link } : {}),
        now: args.now,
        leaseTtlMs: args.leaseTtlMs ?? AGENT_SESSION_LEASE_TTL_MS
      })
    )
  }

  /** Settle the failed attach and its reservation in one durable transaction. */
  settleFailedAcquisition = (args: AgentSessionFailedAcquisitionSettlement) =>
    this.transact((draft) => settleFailedAgentSessionAcquisition(draft, args))

  settleFailedPostAcquisitionAttachment = (
    args: AgentSessionFailedPostAcquisitionAttachmentSettlement
  ) => this.transact((draft) => settleFailedAgentSessionPostAcquisitionAttachment(draft, args))

  /**
   * Makes another agent's segment the chat's live one, in one transaction: the live fields move
   * into `dormantSegments` and the target's become the record's top-level fields. Refused unless
   * the lease is released, so the caller has proven the outgoing agent's exit.
   */
  switchLiveSegment = (
    sessionId: string,
    plan: AgentSessionSegmentSwitchPlan
  ): Promise<AgentSessionRecord> =>
    this.mutate(sessionId, (record) => switchAgentSessionLiveSegment(record, plan))

  /** Publish a fresh same-harness segment only if the retained transcript commits with it. */
  portableRewindReceipt(
    sessionId: string,
    plan: AgentSessionSegmentSwitchPlan,
    operation: Parameters<typeof settleAgentSessionOperationInto>[1]
  ): JournalOperationReceipt {
    return this.transactions.receipt((draft) => {
      const record = draft.records.get(sessionId)!
      const next = switchAgentSessionLiveSegment(record, plan)
      draft.records.set(sessionId, {
        ...next,
        ...(record.launchArgs ? { launchArgs: record.launchArgs } : {})
      })
      settleAgentSessionOperationInto(draft, operation)
    })
  }

  /** The archived provider past cannot safely be resumed, but its segment ownership is restored. */
  restoreRewindUndoReceipt(
    sessionId: string,
    original: AgentSessionRecord,
    plan: AgentSessionSegmentSwitchPlan
  ): JournalOperationReceipt {
    return this.transactions.receipt((draft) => {
      const { rewind: _rewind, ...current } = draft.records.get(sessionId)!
      const next = switchAgentSessionLiveSegment(current, plan)
      draft.records.set(sessionId, {
        ...next,
        dormantSegments: original.dormantSegments ?? [],
        ...(original.launchArgs ? { launchArgs: original.launchArgs } : {})
      })
    })
  }

  /** Clears the handoff a send delivered, in the transaction of the journal row that says so. */
  handoffSentReceipt = (sessionId: string, switchItemId: string): JournalOperationReceipt =>
    this.transactions.receipt((draft) =>
      clearAgentSessionPendingHandoff(draft, sessionId, switchItemId)
    )

  renewLease = (args: AgentSessionLeaseRenewal): Promise<AgentSessionRecord> =>
    this.renewLeases([args]).then(([renewed]) => renewed)

  async renewLeases(renewals: readonly AgentSessionLeaseRenewal[]): Promise<AgentSessionRecord[]> {
    return this.transact((draft) =>
      renewAgentSessionLeases(draft, renewals, AGENT_SESSION_LEASE_TTL_MS)
    )
  }

  async evictProvenDeadOwner(args: {
    sessionId: string
    expectedFence: number
    probe: AgentSessionOwnerProbe
    now: number
  }): Promise<AgentSessionRecord> {
    return this.mutate(args.sessionId, (record) => evictAgentSessionOwner({ ...args, record }))
  }

  transitionHandoff = (
    sessionId: string,
    transition: (record: AgentSessionRecord) => AgentSessionRecord
  ): Promise<AgentSessionRecord> => this.mutate(sessionId, transition)

  /**
   * Adjudicate loaded leases, or only the addressed session. No lease grants a writer until it
   * appears here. On a newer database, verdicts stay in memory only: they are re-derived at every
   * start, and none grants a writer there, since every grant is a write.
   */
  async reconcileOnRestart(
    args: AgentSessionRestartProbeArgs
  ): Promise<Map<string, AgentSessionRecord>> {
    const probes = await collectAgentSessionRestartProbes(this, args)
    return this.transact((draft) => applyAgentSessionRestartProbes(draft, probes, args.now), {
      inMemoryWhenReadOnly: true
    })
  }

  /** Admits one non-reservation mutation through the durable ledger. */
  admitOperation = (args: AgentSessionOperationAdmission): Promise<AgentSessionOperationDecision> =>
    this.transact((draft) => admitAgentSessionOperationInto(draft, args))

  /** Send ids stay global after a caller reconnects under a different identity. */
  admitGlobalOperation = (
    args: AgentSessionOperationAdmission
  ): Promise<AgentSessionOperationDecision> =>
    this.transact((draft) => admitAgentSessionGlobalOperationInto(draft, args))

  admitMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    this.transact((draft) => admitAgentSessionMutationOperation(draft, args))

  /** The ledger's answer alone, placing nothing; `admitMutationOperation` is the transaction. */
  evaluateMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    evaluateAgentSessionMutationOperation(this.state, args)

  /** Durable compare-and-swap for the right to run an admitted operation's effect: two replays both
   *  read `pending`, and only a conditional swap tells the one that may run from the one that must
   *  replay. */
  claimOperation = (args: Parameters<typeof claimAgentSessionOperationInto>[1]) =>
    this.transact((draft) => claimAgentSessionOperationInto(draft, args))

  /** Admission and, when `claimAfter` allows, the claim: one durable write before the effect. */
  admitAndClaimOperation = (
    args: Parameters<typeof admitAndClaimAgentSessionOperationInto>[1],
    claimAfter: ClaimAfterAdmission
  ) => this.transact((draft) => admitAndClaimAgentSessionOperationInto(draft, args, claimAfter))

  recordOperationOutcome = (
    args: Parameters<typeof settleAgentSessionOperationInto>[1]
  ): Promise<void> => this.transact((draft) => settleAgentSessionOperationInto(draft, args))

  /** Settlement committed with its journal write; a new submission also clears Sleep in that draft. */
  operationOutcomeReceipt = (args: Parameters<typeof agentSessionOperationOutcomeReceipt>[1]) =>
    agentSessionOperationOutcomeReceipt(this.transactions, args)

  /** Automatic queue admission uses the same record transition as a client's send receipt. */
  submissionReceipt = (sessionId: string) =>
    this.transactions.receipt(() => {}, { submissionSessionId: sessionId })

  admittedSendCount = (sessionId: string) => this.transactions.admittedSendCount(sessionId)

  commitOperationReceipt = (receipt: JournalOperationReceipt) =>
    this.transactions.commitReceipt(receipt)

  readCommandReceipt = (...args: Parameters<AgentSessionStoreTransactions['readCommandReceipt']>) =>
    this.transactions.readCommandReceipt(...args)

  replaceSessionOptions = (args: AgentSessionOptionsReplacement): Promise<AgentSessionRecord> =>
    this.mutate(args.sessionId, (record) => replaceAgentSessionRecordOptions(record, args))

  /** One options revision from `agent-session-record-options`, decided against the record this
   *  ordered write holds. */
  reviseSessionOptions = <A extends { sessionId: string }>(
    revise: (record: AgentSessionRecord, args: A) => AgentSessionRecord,
    args: A
  ) => this.mutate(args.sessionId, (record) => revise(record, args))

  async retireClaimKey(keyId: string, now: number): Promise<void> {
    await this.transact((draft) => retireAgentSessionClaimKey(draft, keyId, now))
  }

  private async mutate(
    sessionId: string,
    apply: (record: AgentSessionRecord) => AgentSessionRecord
  ): Promise<AgentSessionRecord> {
    return this.transact((draft) => {
      const record = draft.records.get(sessionId)
      if (!record) {
        throw draft.unreadableRecords.has(sessionId)
          ? agentSessionRefusalError('execution_owner_reconciling', { reason: 'recordUnreadable' })
          : agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
      }
      const next = apply(record)
      draft.records.set(sessionId, next)
      return next
    })
  }

  /** Told, once committed, of each session a transaction wrote a proof of death for — whichever
   *  transition wrote it, since every one lands here. Must not throw. */
  onDeathEvidence(listener: (sessionId: string) => void): () => void {
    this.deathEvidenceListeners.add(listener)
    return () => this.deathEvidenceListeners.delete(listener)
  }

  /** Told, once committed, when the store records its first chat. Must not throw. */
  onFirstRecord(listener: () => void): () => void {
    this.firstRecordListeners.add(listener)
    return () => this.firstRecordListeners.delete(listener)
  }

  /** Serializes every mutation. `apply` changes only the draft it is given; readers see the change
   *  once its rows have committed. */
  private transact = async <T>(
    apply: (draft: AgentSessionStoreState) => T,
    options?: { inMemoryWhenReadOnly?: boolean }
  ): Promise<T> => {
    let proven: string[] = []
    let heldBefore = true
    const result = await this.transactions.transact((draft) => {
      heldBefore = this.holdsRecords()
      if (this.deathEvidenceListeners.size === 0) {
        return apply(draft)
      }
      const before = new Map(
        [...draft.records].map(([id, record]) => [id, record.lease.deathEvidence])
      )
      const applied = apply(draft)
      proven = [...draft.records]
        .filter(([id, { lease }]) => lease.deathEvidence && lease.deathEvidence !== before.get(id))
        .map(([id]) => id)
      return applied
    }, options)
    for (const sessionId of proven) {
      this.deathEvidenceListeners.forEach((listener) => listener(sessionId))
    }
    if (!heldBefore && this.holdsRecords()) {
      this.firstRecordListeners.forEach((listener) => listener())
    }
    return result
  }
}

/** What a switch changes on the record; the target is a dormant segment to resume or a new one. */
export type AgentSessionSegmentSwitchPlan = {
  /** Names the outgoing segment when the chat has never switched before. */
  outgoingSegmentId: string
  /** The last journal item the outgoing segment made. */
  endedAfterItemId: string | null
  /** Drops the outgoing segment instead of keeping it, to undo a switch whose target never ran. */
  discardOutgoing?: true
  target:
    | {
        kind: 'resume'
        segmentId: string
        /** Replaces the segment's own when set. */
        options?: Record<string, string>
        permissionMode?: string
      }
    | {
        kind: 'fresh'
        segmentId: string
        provider: StructuredAgentId
        accountHome: AgentSessionAccountHome
        options?: Record<string, string>
        permissionMode?: string
        /** Names the provider context boundary, so a Claude session id is derived anew. */
        contextOperationId: string
      }
  pendingHandoff: AgentSessionPendingHandoff | null
  now: number
}

export class AgentSessionSegmentSwitchError extends Error {
  constructor(readonly reason: 'rewind-in-progress' | 'segment-missing') {
    super(`agent_session_segment_switch_${reason}`)
    this.name = 'AgentSessionSegmentSwitchError'
  }
}

function outgoingSegment(
  record: AgentSessionRecord,
  plan: AgentSessionSegmentSwitchPlan
): AgentSessionDormantSegment {
  return {
    segmentId: record.liveSegmentId ?? plan.outgoingSegmentId,
    provider: record.provider,
    providerHandleChain: record.providerHandleChain,
    ...(record.providerContextBoundary
      ? { providerContextBoundary: record.providerContextBoundary }
      : {}),
    accountHome: record.accountHome,
    ...(record.options ? { options: record.options } : {}),
    ...(record.permissionMode === undefined ? {} : { permissionMode: record.permissionMode }),
    ...(record.launchArgs ? { launchArgs: [...record.launchArgs] } : {}),
    endedAtFence: record.lease.runtimeFence,
    endedAfterItemId: plan.endedAfterItemId
  }
}

/** The record with its live segment moved aside and the plan's target live. The fence is left
 *  where it is, so it never decreases; the proven link belonged to the outgoing chain. */
export function switchAgentSessionLiveSegment(
  record: AgentSessionRecord,
  plan: AgentSessionSegmentSwitchPlan
): AgentSessionRecord {
  const { lease } = record
  if (!agentSessionLeaseIsReleased(lease) || lease.ownerProcess !== null) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  if (record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded') {
    throw new AgentSessionSegmentSwitchError('rewind-in-progress')
  }
  const dormant = record.dormantSegments ?? []
  const { target } = plan
  const resumed =
    target.kind === 'resume' ? dormant.find((s) => s.segmentId === target.segmentId) : undefined
  if (target.kind === 'resume' && !resumed) {
    throw new AgentSessionSegmentSwitchError('segment-missing')
  }
  const kept = dormant.filter((segment) => segment.segmentId !== resumed?.segmentId)
  const dormantSegments = (
    plan.discardOutgoing ? kept : [...kept, outgoingSegment(record, plan)]
  ).slice(-MAX_AGENT_SESSION_DORMANT_SEGMENTS)
  const {
    providerContextBoundary: _boundary,
    options: _options,
    permissionMode: _permissionMode,
    launchArgs: _launchArgs,
    pendingHandoff: _pendingHandoff,
    ...rest
  } = record
  return {
    ...rest,
    ...liveSegmentFields(target, resumed, record, plan.now),
    liveSegmentId: target.segmentId,
    dormantSegments,
    ...(plan.pendingHandoff ? { pendingHandoff: plan.pendingHandoff } : {}),
    lease: { ...lease, provenHandleLinkId: null },
    updatedAt: plan.now
  }
}

type LiveSegmentFields = Pick<
  AgentSessionRecord,
  'provider' | 'providerHandleChain' | 'accountHome'
> &
  Partial<
    Pick<
      AgentSessionRecord,
      'providerContextBoundary' | 'options' | 'permissionMode' | 'launchArgs'
    >
  >

/** The top-level fields of the segment going live: a resumed one keeps its own, a new one starts
 *  with an empty chain and a boundary of its own. */
function liveSegmentFields(
  target: AgentSessionSegmentSwitchPlan['target'],
  resumed: AgentSessionDormantSegment | undefined,
  record: AgentSessionRecord,
  now: number
): LiveSegmentFields {
  if (resumed && target.kind === 'resume') {
    const options = target.options ?? resumed.options
    const permissionMode = target.permissionMode ?? resumed.permissionMode
    return {
      provider: resumed.provider,
      providerHandleChain: resumed.providerHandleChain,
      accountHome: resumed.accountHome,
      ...(resumed.providerContextBoundary
        ? { providerContextBoundary: resumed.providerContextBoundary }
        : {}),
      ...(options ? { options } : {}),
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(resumed.launchArgs ? { launchArgs: resumed.launchArgs } : {})
    }
  }
  if (target.kind !== 'fresh') {
    throw new AgentSessionSegmentSwitchError('segment-missing')
  }
  return {
    provider: target.provider,
    providerHandleChain: [],
    accountHome: target.accountHome,
    providerContextBoundary: {
      operationId: target.contextOperationId,
      afterFence: record.lease.runtimeFence,
      clearedAt: now
    },
    ...(target.options ? { options: target.options } : {}),
    ...(target.permissionMode === undefined ? {} : { permissionMode: target.permissionMode })
  }
}

function clearAgentSessionPendingHandoff(
  draft: AgentSessionStoreState,
  sessionId: string,
  switchItemId: string
): void {
  const record = draft.records.get(sessionId)
  if (record?.pendingHandoff?.switchItemId !== switchItemId) {
    return
  }
  const { pendingHandoff: _sent, ...rest } = record
  draft.records.set(sessionId, { ...rest, updatedAt: Date.now() })
}
