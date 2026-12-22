/**
 * Client state that still references an SSH target. Linking SSH access refuses any of it, since
 * hiding the target would strand it.
 */
import type { Store } from '../../persistence'
import { getDefaultWorkspaceSession } from '../../../shared/constants'
import { toSshExecutionHostId } from '../../../shared/execution-host'
import { GLOBAL_WORKSPACE_SESSION_FIELDS } from '../../../shared/workspace-session-host-field-ownership'
import type {
  QuirkydTargetBlocker,
  QuirkydTargetDependency,
  QuirkydTargetDependencyKind
} from './ssh-target-quirkyd-blockers'

export type DependentStateStore = Pick<
  Store,
  | 'getAllWorktreeMetaForHost'
  | 'getSshRemotePtyLeases'
  | 'getWorkspaceSession'
  | 'getWorkspaceSessionHostIds'
  | 'listAutomations'
>

const MAX_NAMES = 5

export function collectDependentStateBlockers(
  store: DependentStateStore,
  targetId: string
): QuirkydTargetBlocker[] {
  const hostId = toSshExecutionHostId(targetId)
  const readers: [QuirkydTargetDependencyKind, () => string[]][] = [
    ['workspace-session', () => workspaceSessionReferences(store, hostId)],
    [
      'automation',
      () =>
        store
          .listAutomations()
          .filter((a) => a.executionTargetType === 'ssh' && a.executionTargetId === targetId)
          .map((a) => a.name)
    ],
    ['worktree-metadata', () => Object.keys(store.getAllWorktreeMetaForHost(hostId))],
    // Why every status: a terminated lease is still a saved record pointing at this host.
    [
      'terminal-lease',
      () => store.getSshRemotePtyLeases(targetId).map((lease) => `${lease.ptyId} (${lease.state})`)
    ]
  ]
  const dependencies: QuirkydTargetDependency[] = []
  const unreadable: QuirkydTargetDependencyKind[] = []
  for (const [kind, read] of readers) {
    let names: string[]
    try {
      names = read()
    } catch {
      unreadable.push(kind)
      continue
    }
    if (names.length > 0) {
      dependencies.push({ kind, count: names.length, names: names.slice(0, MAX_NAMES) })
    }
  }
  const blockers: QuirkydTargetBlocker[] = []
  if (dependencies.length > 0) {
    blockers.push({
      code: 'quirkyd_migration_dependent_state',
      dependencies
    })
  }
  if (unreadable.length > 0) {
    blockers.push({
      code: 'quirkyd_migration_dependency_unverifiable',
      sources: unreadable
    })
  }
  return blockers
}

/** Non-default host-owned fields of the host's partition, plus a local session pointed at the host. */
function workspaceSessionReferences(store: DependentStateStore, hostId: string): string[] {
  const references: string[] = []
  if (store.getWorkspaceSession().activeWorkspaceExecutionHostId === hostId) {
    references.push('active workspace')
  }
  if (!store.getWorkspaceSessionHostIds().some((id) => id === hostId)) {
    return references
  }
  const defaults: Record<string, unknown> = { ...getDefaultWorkspaceSession() }
  // A partition's global fields are copies of client-wide focus and history, not host state.
  const globalFields = new Set<string>(GLOBAL_WORKSPACE_SESSION_FIELDS)
  for (const [field, value] of Object.entries(store.getWorkspaceSession(hostId))) {
    if (globalFields.has(field)) {
      continue
    }
    if (!isEmptyValue(value) && JSON.stringify(value) !== JSON.stringify(defaults[field])) {
      references.push(field)
    }
  }
  return references
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true
  }
  if (Array.isArray(value)) {
    return value.length === 0
  }
  return typeof value === 'object' && Object.keys(value).length === 0
}

export function dependentStateMessage(dependencies: QuirkydTargetDependency[]): string {
  const parts = dependencies.map(
    ({ kind, count, names }) => `${kind} ×${count}${names?.length ? ` (${names.join(', ')})` : ''}`
  )
  return (
    `This SSH target is still referenced by saved Quirky state: ${parts.join('; ')}. ` +
    'Remove it before linking SSH access.'
  )
}
