import { sha256 } from '../content-digest'
import { approvalOf } from '../project-approval'
import type { IndexContext } from '../refresh/index-context'
import { THIS_HOST } from '../refresh/index-request'
import { RefreshCancelled, RefreshStopped } from '../refresh/workspace-source'
import type { Approval } from '../store/index-store'
import {
  OBSERVATION_LIMITS,
  OBSERVATION_VERSION,
  type ImportReceipt,
  type ImportResult,
  type ObservationInput,
  type ObservationLimits,
  type ObservationRefusal,
  type ObservationSummary,
  type PipelineAttempt,
  type ReadResult,
  type RequestResult,
  type StatusResult
} from './observation-contract'
import { openObservationDb } from './observation-db'
import { ObservationStore, type StoredApproval } from './observation-store'
import { applyAnswers, askOwner, withdrawQuestions } from './owner-consent'
import type { RunBinding } from './run-binding'
import { RunFileUnreadable, runFileText } from './run-file'
import { readSpanExport } from './span-export'
import type { RunSpans } from './span-records'

const version = OBSERVATION_VERSION
const unavailable = (reason: string): ObservationRefusal => ({
  version,
  status: 'unavailable',
  reason
})
const refused = (reason: string): ImportResult => ({ version, status: 'refused', reason })

type ReadableRun = {
  approvalId: string
  binding: RunBinding
  /** Rises when an import adds a span. */
  revision: number
  pipelineAttempt: PipelineAttempt | null
}
export type ObservedRun = ReadableRun & RunSpans & { summary: ObservationSummary }

/** The same for an approval of another project and for one that never was. */
const NOT_FOUND = 'approval_not_found'

const CLOSED: Record<Exclude<StoredApproval['state'], 'active'>, string> = {
  requested: 'awaiting_owner',
  stopped: 'stopped',
  declined: 'declined',
  erased: 'erased'
}

/** Spans of approved test runs: asking the owner, importing, reading, stopping and erasing. */
export class Observations {
  /** Projects with an import under way. A second one is refused, never queued. */
  private readonly importing = new Set<string>()

  constructor(
    private readonly store: ObservationStore,
    private readonly limits: ObservationLimits = OBSERVATION_LIMITS
  ) {}

  /** Runs before every question of this plugin, so nothing outlives its grant or its time. */
  purge(approval: Approval): void {
    this.store.purge(approval)
  }

  async request(
    context: IndexContext,
    projectKey: string,
    input: ObservationInput<'request_observations'>
  ): Promise<RequestResult> {
    const { binding } = input
    const catalog = await context.projects.catalog()
    // A workspace of another project gets the same answer as one that isn't there.
    if (!approvalOf(catalog).get(projectKey)?.has(binding.workspaceId)) {
      return unavailable('workspace_not_found')
    }
    if (binding.build.kind === 'commit' && binding.workspaceId.startsWith('folder:')) {
      return unavailable('no_revisions')
    }
    const approval = this.store.request(projectKey, input)
    if (!approval) {
      return unavailable('too_many_approvals')
    }
    if (!(await askOwner(context, this.store, approval, catalog))) {
      return unavailable('owner_unavailable')
    }
    await applyAnswers(context, this.store, projectKey)
    return this.described(projectKey, approval.id)
  }

  async import(
    context: IndexContext,
    projectKey: string,
    { approvalId, export: chosen }: ObservationInput<'import_observations'>
  ): Promise<ImportResult> {
    await applyAnswers(context, this.store, projectKey)
    const approval = this.store.approval(projectKey, approvalId)
    if (!approval) {
      return refused(NOT_FOUND)
    }
    if (approval.state !== 'active' || approval.binding === null) {
      return refused(approval.state === 'active' ? NOT_FOUND : CLOSED[approval.state])
    }
    if (this.importing.has(projectKey)) {
      return refused('busy')
    }
    this.importing.add(projectKey)
    try {
      const { binding } = approval
      const text = await runFileText(
        context,
        projectKey,
        binding.workspaceId,
        chosen,
        this.limits.exportBytes
      )
      const read = readSpanExport(text, projectKey, binding, this.limits)
      if (typeof read === 'string') {
        return refused(read)
      }
      // The grant or the approval can end while the file is read.
      const granted = approvalOf(await context.projects.catalog())
      this.purge(granted)
      if (!granted.has(projectKey)) {
        throw new Error('scope_denied')
      }
      const exportDigest = sha256(text)
      const receipt = this.store.record(
        projectKey,
        approvalId,
        {
          exportDigest,
          via: 'text' in chosen ? 'text' : 'workspace_file',
          caller: context.invocation?.kind ?? 'unknown'
        },
        read
      )
      if (receipt === null || receipt === 'too_many_exports') {
        return refused(receipt ?? 'approval_ended')
      }
      return {
        version,
        status: isPartial(receipt) ? 'partial' : 'imported',
        approvalId,
        exportDigest,
        receipt
      }
    } catch (error) {
      if (error instanceof RunFileUnreadable || error instanceof RefreshStopped) {
        return refused(error.reason)
      }
      if (error instanceof RefreshCancelled) {
        return refused('cancelled')
      }
      throw error
    } finally {
      this.importing.delete(projectKey)
    }
  }

  async status(
    context: IndexContext,
    projectKey: string,
    { approvalId }: ObservationInput<'observation_status'>
  ): Promise<StatusResult> {
    await applyAnswers(context, this.store, projectKey)
    const approvals = this.store
      .approvals(projectKey)
      .filter(({ id }) => approvalId === undefined || id === approvalId)
    if (approvalId !== undefined && approvals.length === 0) {
      return unavailable(NOT_FOUND)
    }
    return {
      version,
      status: 'ok',
      approvals: approvals.map((row) => ({
        ...this.store.describe(row),
        // A project can have many approvals, so the list leaves their spans out.
        summary:
          row.approved_at !== null && row.binding !== null && approvalId !== undefined
            ? this.store.summary(row.id)
            : null
      })),
      capacity: { held: this.store.held(projectKey), limit: this.limits.projectSpans }
    }
  }

  read(
    projectKey: string,
    { approvalId, ids, cursor, limit }: ObservationInput<'read_observations'>
  ): ReadResult {
    const approval = this.readable(projectKey, approvalId)
    if (typeof approval === 'string') {
      return unavailable(approval)
    }
    const { binding, revision } = approval
    const [seen = String(revision), after = ''] = cursor?.split('.') ?? []
    if (seen !== String(revision)) {
      return { version, status: 'stale', reason: 'spans_changed' }
    }
    const { spans, last } = ids
      ? { spans: this.store.pick(approvalId, ids), last: null }
      : this.store.page(approvalId, after, limit)
    return {
      version,
      status: 'ok',
      approvalId,
      binding,
      provenance: { basis: 'imported', host: THIS_HOST },
      spans,
      cursor: last === null ? null : `${revision}.${last}`
    }
  }

  /** What a question about one run reads, or why it may not. Erased spans are never in it. */
  run(
    projectKey: string,
    approvalId: string,
    trace: string | undefined,
    limit: number
  ): ObservedRun | string {
    const approval = this.readable(projectKey, approvalId)
    return typeof approval === 'string'
      ? approval
      : { ...approval, ...this.store.run(approvalId, trace, limit) }
  }

  /** The approval and revision of a run that may be read now, or why it may not. */
  readable(projectKey: string, approvalId: string): ReadableRun | string {
    const approval = this.store.approval(projectKey, approvalId)
    if (!approval) {
      return NOT_FOUND
    }
    const { state, binding, revision, pipelineAttempt } = approval
    if (state !== 'active' && state !== 'stopped') {
      return CLOSED[state]
    }
    return binding === null ? NOT_FOUND : { approvalId, binding, revision, pipelineAttempt }
  }

  async stop(
    context: IndexContext,
    projectKey: string,
    { approvalId }: ObservationInput<'stop_observations'>
  ): Promise<RequestResult> {
    this.store.stop(projectKey, approvalId)
    await applyAnswers(context, this.store, projectKey)
    await withdrawQuestions(context, this.store, projectKey)
    return this.described(projectKey, approvalId)
  }

  async erase(
    context: IndexContext,
    projectKey: string,
    { approvalId }: ObservationInput<'erase_observations'>
  ): Promise<StatusResult> {
    const wanted = this.store
      .approvals(projectKey)
      .filter(({ id }) => approvalId === 'all' || id === approvalId)
    if (approvalId !== 'all' && wanted.length === 0) {
      return unavailable(NOT_FOUND)
    }
    for (const { id } of wanted) {
      this.store.erase(projectKey, id)
    }
    await applyAnswers(context, this.store, projectKey)
    await withdrawQuestions(context, this.store, projectKey)
    return this.status(context, projectKey, approvalId === 'all' ? {} : { approvalId })
  }

  /** Shows open questions again after a restart of the host, and takes back the ended ones. */
  async tend(context: IndexContext, approval: Approval): Promise<void> {
    const catalog = await context.projects.catalog()
    for (const projectKey of approval.keys()) {
      await applyAnswers(context, this.store, projectKey)
      for (const row of this.store.approvals(projectKey)) {
        await askOwner(context, this.store, row, catalog)
      }
      await withdrawQuestions(context, this.store, projectKey)
    }
  }

  close(): void {
    this.store.close()
  }

  private described(projectKey: string, id: string): RequestResult {
    const row = this.store.approval(projectKey, id)
    return row ? { version, status: 'ok', ...this.store.describe(row) } : unavailable(NOT_FOUND)
  }
}

function isPartial(receipt: ImportReceipt): boolean {
  const { skipped, rejected, conflicts, dropped, foreign } = receipt
  return skipped + rejected + conflicts + dropped + foreign > 0
}

export function openObservations(profileDirectory: string): Observations {
  return new Observations(new ObservationStore(openObservationDb(profileDirectory)))
}
