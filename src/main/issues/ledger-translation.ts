import { IssuesError } from '../../shared/issues/issues-error'
import {
  LedgerError,
  type LedgerRequest,
  type LedgerResponse,
  type LedgerRuntimeIdentity,
  type LedgerSummary
} from '../../shared/ledger'
import type { IssueActor } from '../../shared/issues/issue-types'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'
import type { IssueTarget } from './issue-project-resolution'
import {
  applyPlannedChanges,
  editEntry,
  fileEntry,
  issueTarget,
  listEntries,
  planApprove,
  planStateChange,
  requireId,
  setEntryState,
  showEntry,
  UNSUPPORTED_MESSAGE,
  type LedgerResponder,
  type PlannedEntryChange
} from './issues-ledger-requests'
import { issueToLedgerEntry } from './issues-ledger-entries'
import type { IssuesService } from './issues-service'

const UNSUPPORTED_OPERATIONS: readonly LedgerRequest['operation'][] = [
  'revert',
  'import',
  'delete-entries',
  'delete-ledger',
  'attach'
]

/** Thrown for `removal-preview`, which stays on the old ledger store; callers route it there. */
export class LedgerTranslationFallbackError extends Error {
  constructor(public readonly operation: LedgerRequest['operation']) {
    super(`Ledger operation ${operation} is not translated to Issues`)
    this.name = 'LedgerTranslationFallbackError'
  }
}

export type LedgerTranslationContext = {
  runtime?: LedgerRuntimeIdentity
  /** Needed only by the UI `catalog` operation, to list one ledger per project. */
  catalog?: () => LedgerCatalog | Promise<LedgerCatalog>
}

const DEFAULT_RUNTIME: LedgerRuntimeIdentity = { runtimeId: 'issues', profileId: 'issues' }

/** Whether `translateLedgerRequest` handles the operation; `removal-preview` is the only fallback. */
export function isTranslatedLedgerOperation(operation: LedgerRequest['operation']): boolean {
  return operation !== 'removal-preview'
}

/**
 * Runs an old-style ledger request against Issues and answers in the old response shape.
 * Throws `LedgerTranslationFallbackError` for `removal-preview`.
 */
export async function translateLedgerRequest(
  request: LedgerRequest,
  actor: IssueActor,
  service: IssuesService,
  context: LedgerTranslationContext = {}
): Promise<LedgerResponse> {
  if (request.operation === 'removal-preview') {
    throw new LedgerTranslationFallbackError(request.operation)
  }
  if (UNSUPPORTED_OPERATIONS.includes(request.operation)) {
    throw new LedgerError('unsupported', UNSUPPORTED_MESSAGE)
  }
  try {
    return await translate(request, actor, service, context)
  } catch (error) {
    throw error instanceof IssuesError ? toLedgerError(error) : error
  }
}

function toLedgerError(error: IssuesError): LedgerError {
  switch (error.code) {
    case 'not_found':
      return new LedgerError('not-found', error.message, error.details)
    case 'conflict':
      return new LedgerError('conflict', error.message, error.details)
    case 'ambiguous':
      return new LedgerError('owner-ambiguous', error.message, error.details)
    case 'invalid_argument':
      return new LedgerError('invalid-request', error.message, error.details)
    case 'unavailable':
      return new LedgerError('incompatible-store', error.message, error.details)
  }
}

async function translate(
  request: LedgerRequest,
  actor: IssueActor,
  service: IssuesService,
  context: LedgerTranslationContext
): Promise<LedgerResponse> {
  const runtime = context.runtime ?? DEFAULT_RUNTIME
  const respond: LedgerResponder = async (target, extra) => ({
    schemaVersion: 1,
    runtime,
    ledger: await ledgerSummary(service, target, runtime),
    ...extra
  })

  switch (request.operation) {
    case 'catalog':
      return catalogResponse(service, runtime, context)
    case 'file':
      return fileEntry(request, actor, service, respond)
    case 'list':
      return listEntries(request, service, respond)
    case 'review': {
      const target = issueTarget(request.target)
      const { items } = await service.triage({ target })
      return respond(target, {
        candidates: items.map((item) => ({
          entry: issueToLedgerEntry(item.issue),
          stale: item.stale,
          reason: 'unreviewed'
        }))
      })
    }
    case 'show': {
      const target = issueTarget(request.target)
      return respond(target, { entry: await showEntry(service, requireId(request), target) })
    }
    case 'edit': {
      const target = issueTarget(request.target)
      return respond(target, { entry: await editEntry(request, actor, service, target) })
    }
    case 'state': {
      const target = issueTarget(request.target)
      if (!request.state) {
        throw new LedgerError('invalid-request', 'state requires a lifecycle state')
      }
      const entry = await setEntryState(
        service,
        actor,
        target,
        { id: requireId(request), revision: request.ifRevision },
        request.state
      )
      return respond(target, { entry })
    }
    case 'approve':
    case 'bulk-state': {
      const target = issueTarget(request.target)
      if (request.operation === 'bulk-state' && request.confirmed !== true) {
        throw new LedgerError('confirmation-required', 'Bulk state change requires confirmation')
      }
      const planned: PlannedEntryChange[] = []
      for (const selection of request.selections ?? []) {
        planned.push(
          request.operation === 'approve'
            ? await planApprove(service, target, selection)
            : await planStateChange(service, target, selection, request.state ?? 'open')
        )
      }
      const entries = await applyPlannedChanges(service, actor, planned)
      return respond(target, { entries })
    }
    case 'settings': {
      const target = issueTarget(request.target)
      if (request.staleAfterDays !== undefined) {
        await service.setSettings(
          {
            projectKey: await service.resolveProjectKey(target),
            staleDays: request.staleAfterDays
          },
          actor
        )
      }
      return respond(target, {})
    }
    case 'revert':
    case 'import':
    case 'delete-entries':
    case 'delete-ledger':
    case 'attach':
    case 'removal-preview':
      throw new LedgerError('unsupported', UNSUPPORTED_MESSAGE)
  }
}

async function ledgerSummary(
  service: IssuesService,
  target: IssueTarget,
  runtime: LedgerRuntimeIdentity
): Promise<LedgerSummary | null> {
  if (target.group !== undefined) {
    return null
  }
  const projectKey = await service.resolveProjectKey(target)
  return summaryForKey(service, projectKey, runtime)
}

async function summaryForKey(
  service: IssuesService,
  projectKey: string,
  runtime: LedgerRuntimeIdentity,
  owner: LedgerSummary['owner'] = ownerFromKey(projectKey)
): Promise<LedgerSummary> {
  const settings = await service.getSettings(projectKey)
  const summary = await service.summary({ target: { project: projectKey } })
  const project = summary.perProject.find((item) => item.projectKey === projectKey)
  const entryCount = project?.openCount ?? 0
  return {
    ledgerId: projectKey,
    tier: 'project',
    revision: summary.revision,
    owner,
    formerOwner: null,
    runtime,
    entryCount,
    nextSequence: entryCount + 1,
    staleAfterDays: settings.staleDays,
    sourceEquivalences: []
  }
}

function ownerFromKey(projectKey: string): LedgerSummary['owner'] {
  return projectKey.startsWith('project:')
    ? { tier: 'project', id: projectKey.slice('project:'.length) }
    : null
}

async function catalogResponse(
  service: IssuesService,
  runtime: LedgerRuntimeIdentity,
  context: LedgerTranslationContext
): Promise<LedgerResponse> {
  if (!context.catalog) {
    throw new LedgerError('unsupported', UNSUPPORTED_MESSAGE)
  }
  const catalog = await context.catalog()
  const keys = [
    ...catalog.projects.map((project) => ({ key: `project:${project.id}`, owner: project.id })),
    ...catalog.folders.map((folder) => ({ key: `folder:${folder.id}`, owner: null }))
  ]
  const ledgers: LedgerSummary[] = []
  for (const { key, owner } of keys) {
    const { perProject } = await service.summary({ target: { project: key } })
    if (perProject.length === 0) {
      continue
    }
    ledgers.push(
      await summaryForKey(
        service,
        key,
        runtime,
        owner === null ? null : { tier: 'project', id: owner }
      )
    )
  }
  return { schemaVersion: 1, runtime, ledger: null, ledgers }
}
