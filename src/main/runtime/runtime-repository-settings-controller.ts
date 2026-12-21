import { isFolderRepo } from '../../shared/repo-kind'
import { commitProvenRepoKindChange } from '../folder-repo-git-conversion'
import type { Repo } from '../../shared/repo-types'
import type { RuntimeRepoSelector } from './runtime-repo-selector'
import type { GhAccountBinding } from '../../shared/github/account-binding'
import { invalidateAuthorizedRootsCache } from '../ipc/registered-worktree-roots-cache'
import { prepareLocalWorktreeRootForRepo } from '../worktree-root-preparation'
import type { RuntimeStore } from './runtime-store-contract'
import { assertWslMoveRepoWritable } from '../persistence/moving-wsl-projects/wsl-move-scope-guard'
import {
  markDetachedLedgers,
  type DetachedLedgerRemoval,
  type ExpectedLedgerRevision,
  type LedgerCatalogRemoval
} from './runtime-ledger-catalog-removal'
import { teardownStops } from './owned-session-teardown-policy'

const PROJECT_TERMINAL_STOP_BUDGET_MS = 10_000

type RuntimeRepositorySettingsDependencies = {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  forgetTerminalTopology: (repoId: string) => void
  /** Optional so test doubles and older wiring keep removing without it. */
  stopProjectTerminals?: (
    repo: Repo,
    options: { deadline: number; closeStructuredSessions: boolean }
  ) => Promise<unknown>
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  notifyWorktreesChanged?: (repoId: string, options: { invalidateGitScans: false }) => void
  withCatalogRemoval?: LedgerCatalogRemoval
}

type RepositoryUpdates = Partial<
  Pick<
    Repo,
    | 'displayName'
    | 'badgeColor'
    | 'repoIcon'
    | 'upstream'
    | 'hookSettings'
    | 'editorFormatter'
    | 'worktreeBaseRef'
    | 'worktreeBasePath'
    | 'kind'
    | 'symlinkPaths'
    | 'dictationTerms'
    | 'issueSourcePreference'
    | 'defaultJiraProject'
    | 'externalWorktreeVisibility'
    | 'externalWorktreeVisibilityPromptDismissedAt'
    | 'externalWorktreeInboxBaselinePaths'
    | 'importedExternalWorktreePaths'
    | 'agentWorktreeVisibility'
    | 'customWorktreeVisibilitySources'
    | 'worktreeVisibilitySourcePreferences'
    | 'projectGroupId'
    | 'projectGroupOrder'
  >
> & {
  sourceControlAi?: Repo['sourceControlAi'] | null
  workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
  externalWorktreeDiscoverySuppressedAt?: Repo['externalWorktreeDiscoverySuppressedAt'] | null
  hiddenAt?: number | null
  /** Only `null` clears; `omitUndefined` drops a stripped (undefined) field so it never unbinds. */
  ghAccount?: GhAccountBinding | null
}

const WORKTREE_VISIBILITY_INPUTS = [
  'externalWorktreeVisibility',
  'importedExternalWorktreePaths',
  'agentWorktreeVisibility',
  'worktreeBasePath',
  'customWorktreeVisibilitySources',
  'worktreeVisibilitySourcePreferences'
] as const satisfies readonly (keyof RepositoryUpdates)[]

// Why: the schema answers `undefined` for a value it rejected, which must not read as "reset".
const REJECTABLE_UPDATES = [
  'displayName',
  'badgeColor',
  'repoIcon',
  'dictationTerms',
  'ghAccount',
  'defaultJiraProject',
  'customWorktreeVisibilitySources',
  'worktreeVisibilitySourcePreferences',
  'sourceControlAi'
] as const satisfies readonly (keyof RepositoryUpdates)[]

/** The window's updates as written: an `undefined` it sent resets that field. */
function windowRepoUpdates(updates: RepositoryUpdates): Partial<RepositoryUpdates> {
  const written = { ...updates }
  for (const key of REJECTABLE_UPDATES) {
    if (written[key] === undefined) {
      delete written[key]
    }
  }
  if (written.externalWorktreeVisibility === null) {
    written.externalWorktreeVisibility = undefined
  }
  return written
}

function omitUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as Partial<T>
}

export class RuntimeRepositorySettingsController {
  constructor(private readonly deps: RuntimeRepositorySettingsDependencies) {}

  async show(repoSelector: RuntimeRepoSelector): Promise<Repo> {
    return await this.deps.resolveRepo(repoSelector)
  }

  async setBaseRef(repoSelector: string, baseRef: string): Promise<Repo> {
    const store = this.requireStore()
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    if (isFolderRepo(repo)) {
      throw new Error('Folder mode does not support base refs.')
    }
    const updated = store.updateRepo(repo, { worktreeBaseRef: baseRef })
    if (!updated) {
      throw new Error('repo_not_found')
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return updated
  }

  async update(
    repoSelector: RuntimeRepoSelector,
    updates: RepositoryUpdates,
    options?: { clearsOnUndefined?: boolean }
  ): Promise<Repo> {
    const store = this.requireStore()
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    const sanitizedUpdates = options?.clearsOnUndefined
      ? windowRepoUpdates(updates)
      : omitUndefined(updates)
    if ('worktreeBasePath' in updates && updates.worktreeBasePath === undefined) {
      sanitizedUpdates.worktreeBasePath = undefined
    }
    if (
      'externalWorktreeDiscoverySuppressedAt' in updates &&
      updates.externalWorktreeDiscoverySuppressedAt === null
    ) {
      sanitizedUpdates.externalWorktreeDiscoverySuppressedAt = undefined
    }
    if ('sourceControlAi' in updates && updates.sourceControlAi === null) {
      sanitizedUpdates.sourceControlAi = null
    }
    const write = (proven: Pick<Repo, 'folderUpgradeGitRootPath'>): Repo | null => {
      assertWslMoveRepoWritable(store, repo)
      return store.updateRepo(repo, { ...sanitizedUpdates, ...proven })
    }
    const updated =
      sanitizedUpdates.kind === 'git' && isFolderRepo(repo)
        ? await commitProvenRepoKindChange(store, repo, write, true)
        : write({})
    if (!updated) {
      throw new Error('repo_not_found')
    }
    if ('worktreeBasePath' in updates) {
      await prepareLocalWorktreeRootForRepo(store, updated)
      invalidateAuthorizedRootsCache()
    }
    this.deps.invalidateResolvedWorktrees()
    if ('worktreeBasePath' in updates) {
      this.deps.invalidateWorktreeScan(repo.id)
    }
    this.deps.notifyReposChanged()
    if (WORKTREE_VISIBILITY_INPUTS.some((key) => key in updates)) {
      this.deps.notifyWorktreesChanged?.(repo.id, { invalidateGitScans: false })
    }
    return updated
  }

  /** `repo.rm` names a selector; this desktop's own removal names the exact host row. */
  async remove(
    target: string | Repo,
    options?: { expectedLedgers?: ExpectedLedgerRevision[] }
  ): Promise<{ removed: true; ledgers?: DetachedLedgerRemoval[] }> {
    const store = this.deps.getStore()
    if (!store?.removeProjectForHost) {
      throw new Error('runtime_unavailable')
    }
    const repo = typeof target === 'string' ? await this.deps.resolveRepo(target) : target
    assertWslMoveRepoWritable(store, repo)
    // Why here: the host owns these shells; a client only stops the workspaces it has loaded,
    // and older clients stop none. Bounded so repo.rm still answers inside the client's timeout.
    const deadline = Date.now() + PROJECT_TERMINAL_STOP_BUDGET_MS
    const stopProjectTerminals = async (closeStructuredSessions: boolean): Promise<void> => {
      await this.deps
        .stopProjectTerminals?.(repo, { deadline, closeStructuredSessions })
        .catch((error: unknown) => {
          console.warn('[runtime] failed to stop project terminals on removal', error)
        })
    }
    await stopProjectTerminals(false)
    // Why again: a WSL move may have fenced the project while the stop was awaited.
    assertWslMoveRepoWritable(store, repo)
    const removeFromCatalog = (): true => {
      if (!store.removeProjectForHost) {
        throw new Error('runtime_unavailable')
      }
      store.removeProjectForHost(repo)
      return true
    }
    const removed = this.deps.withCatalogRemoval
      ? await this.deps.withCatalogRemoval(
          { repoId: repo.id },
          options?.expectedLedgers,
          removeFromCatalog
        )
      : { result: removeFromCatalog(), ledgers: [] }
    // Why again: a terminal spawned while the first stop ran is past that sweep's snapshot, and
    // nothing can spawn into the project once it is gone. Chats only now: retiring their tabs is
    // irreversible, and the WSL fence above can still refuse the removal.
    await stopProjectTerminals(teardownStops('project-removal', 'structured-chat'))
    this.deps.forgetTerminalTopology(repo.id)
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repo.id)
    invalidateAuthorizedRootsCache()
    this.deps.notifyReposChanged()
    return {
      removed: true,
      ...(removed.ledgers.length ? { ledgers: markDetachedLedgers(removed.ledgers) } : {})
    }
  }

  reorder(orderedIds: string[]): { status: 'applied' | 'rejected' } {
    const store = this.deps.getStore()
    if (!store?.reorderRepos) {
      throw new Error('runtime_unavailable')
    }
    if (!store.reorderRepos(orderedIds)) {
      return { status: 'rejected' }
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return { status: 'applied' }
  }

  private requireStore(): RuntimeStore {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return store
  }
}
