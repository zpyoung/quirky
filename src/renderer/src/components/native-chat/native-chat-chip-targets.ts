import { useAppStore } from '@/store'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { getConnectionId } from '@/lib/connection-context'
import { lookupGitHubWorkItemForSource } from '@/lib/github-work-item-source-lookup'
import { IssuesRpcError, issuesGet, issuesSummary } from '@/runtime/runtime-issues-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { getRuntimeGitCommitCompare } from '@/runtime/runtime-git-diff-client'
import { listRuntimeFiles, searchRuntimeFilePaths } from '@/runtime/runtime-file-search-client'
import type { IssuesPageData } from '@/store/slices/ui/ui-slice-contract-issues-page'
import { nativeChatChipKey } from '../../../../shared/native-chat-chip-scan'
import { isGitRepoKind } from '../../../../shared/repo-kind'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import { buildTaskSourceContextFromRepo } from '../../../../shared/task-source-context'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import type { GitHubWorkItem } from '../../../../shared/github/work-item-types'
import type { GitCommitCompareResult } from '../../../../shared/git-diff-compare-types'
import type { Repo } from '../../../../shared/repo-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { ChatMarkdownAssets, ChatMarkdownChipTarget } from '../chat/markdown'
import type { NativeChatFileLinkContext } from './native-chat-file-link'

// one reply rarely names more; the cap keeps a pasted log from fanning out into host lookups
const MAX_LOOKUPS_PER_BATCH = 24
// a truncated search cannot prove a bare filename is unique, so it settles as unresolved text
const BARE_FILENAME_SEARCH_LIMIT = 32

type ChipScope = Pick<
  NativeChatFileLinkContext,
  'worktreeId' | 'worktreePath' | 'runtimeEnvironmentId'
>

function repositoryOf(worktreeId: string): Repo | null {
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return null
  }
  const state = useAppStore.getState()
  const repoId = state.getKnownWorktreeById(worktreeId)?.repoId
  const repo = repoId ? state.repos.find((candidate) => candidate.id === repoId) : undefined
  return repo && isGitRepoKind(repo) ? repo : null
}

/** The host answered, so the target is settled; anything else (a dropped connection) is not. */
function isHostAnswer(error: unknown): boolean {
  return error instanceof IssuesRpcError || error instanceof RuntimeRpcCallError
}

/** A workspace-relative result the host may name: no root, drive, or segment that escapes it. */
function isSafeWorkspaceRelativePath(relativePath: string): boolean {
  if (
    relativePath === '' ||
    relativePath.startsWith('/') ||
    relativePath.startsWith('\\') ||
    /^[A-Za-z]:/.test(relativePath)
  ) {
    return false
  }
  return relativePath
    .split(/[\\/]/)
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * The sole workspace file named `filename`, asked of the host that owns the workspace. A remote
 * owner or an SSH connection answers a bounded path search; a purely local workspace answers a
 * name-filtered listing, whose cap counts matches. Null when the settled answer is not exactly
 * one permitted file, including a truncated search that cannot prove uniqueness.
 */
async function searchUniqueBareWorkspaceFile(
  scope: ChipScope,
  owner: RuntimeClientTarget,
  filename: string
): Promise<string | null> {
  const connectionId = getConnectionId(scope.worktreeId) ?? undefined
  const context = {
    target: owner,
    worktreeId: scope.worktreeId,
    worktreePath: scope.worktreePath,
    connectionId
  }
  let files: readonly string[]
  let truncated: boolean
  if (owner.kind === 'environment' || connectionId !== undefined) {
    const result = await searchRuntimeFilePaths(context, {
      query: filename,
      limit: BARE_FILENAME_SEARCH_LIMIT
    })
    files = result.files
    truncated = result.truncated
  } else {
    if (!scope.worktreePath) {
      return null
    }
    files = await listRuntimeFiles(context, {
      rootPath: scope.worktreePath,
      nameFilter: filename,
      maxResults: BARE_FILENAME_SEARCH_LIMIT
    })
    truncated = files.length >= BARE_FILENAME_SEARCH_LIMIT
  }
  if (truncated) {
    return null
  }
  const matches = new Set(
    files.filter(
      (relativePath) =>
        isSafeWorkspaceRelativePath(relativePath) && relativePath.split(/[\\/]/).at(-1) === filename
    )
  )
  return matches.size === 1 ? (matches.values().next().value ?? null) : null
}

/**
 * Maps each distinct bare filename to its sole workspace-relative match, or null when the owning
 * host settled that there is none, more than one, or an incomplete search. Names past the batch
 * cap, and names whose lookup went unanswered, are left out so the caller asks again later.
 */
export async function resolveUniqueBareWorkspaceFiles(
  scope: ChipScope,
  filenames: readonly string[]
): Promise<Map<string, string | null>> {
  const distinct = [
    ...new Set(filenames.filter((filename) => !filename.includes('/') && !filename.includes('\\')))
  ].filter((filename) => filename !== '')
  const searched = distinct.slice(0, MAX_LOOKUPS_PER_BATCH)
  const found = new Map<string, string | null>()
  const owner = runtimeTargetForWorkspaceOwner(useAppStore.getState(), {
    workspaceId: scope.worktreeId
  })
  if (!owner) {
    for (const filename of searched) {
      found.set(filename, null)
    }
    return found
  }
  await Promise.all(
    searched.map(async (filename) => {
      try {
        found.set(filename, await searchUniqueBareWorkspaceFile(scope, owner, filename))
      } catch {
        // left out, so this filename is asked about again later
      }
    })
  )
  return found
}

function issuesPageData(scope: ChipScope): IssuesPageData & { target: { workspace: string } } {
  return {
    target: { workspace: scope.worktreeId },
    ...(scope.runtimeEnvironmentId ? { environmentId: scope.runtimeEnvironmentId } : {})
  }
}

/**
 * Resolves and opens issue, pull request and commit chips for one chat's workspace, on the host that
 * owns it. Issues resolve through Quirky issues; once the host names the workspace's issue
 * prefixes, only keys carrying one are looked up, so `UTF-8` or `SHA-256` cost no lookup, and a
 * host that cannot name them has every key looked up. Pull requests resolve through the repo's
 * GitHub work item, commits through commit compare, which rejects unknown and ambiguous revisions.
 * A folder workspace has no repository, so its pull request and commit mentions stay text. A
 * lookup the host refused reports false; one that never reached an answer is left out, so the chat
 * asks again later. Build one per workspace, so answers for another workspace never land here.
 */
export function createNativeChatChipAssets(
  scope: ChipScope
): Required<Pick<ChatMarkdownAssets, 'resolveChips' | 'openChip'>> {
  const pullRequests = new Map<number, GitHubWorkItem>()
  const commits = new Map<string, GitCommitCompareResult>()
  let prefixes: Promise<ReadonlySet<string> | null> | null = null

  async function askIssuePrefixes(owner: RuntimeClientTarget): Promise<ReadonlySet<string> | null> {
    try {
      const summary = await issuesSummary(owner, { target: issuesPageData(scope).target })
      return new Set(summary.perProject.map((project) => project.prefix.toUpperCase()))
    } catch {
      return null
    }
  }

  /** The workspace's issue prefixes, asked once per answer; null when the host could not name
   *  them, and then the next batch asks again. */
  function issuePrefixes(owner: RuntimeClientTarget): Promise<ReadonlySet<string> | null> {
    const asking = (prefixes ??= askIssuePrefixes(owner))
    void asking.then((known) => {
      if (known === null && prefixes === asking) {
        prefixes = null
      }
    })
    return asking
  }

  async function resolveOne(target: ChatMarkdownChipTarget): Promise<boolean> {
    const owner = runtimeTargetForWorkspaceOwner(useAppStore.getState(), {
      workspaceId: scope.worktreeId
    })
    if (!owner) {
      return false
    }
    if (target.kind === 'issue') {
      const known = await issuePrefixes(owner)
      if (known && !known.has(target.key.slice(0, target.key.lastIndexOf('-')))) {
        return false
      }
      const detail = await issuesGet(owner, {
        id: target.key,
        target: issuesPageData(scope).target
      })
      return detail?.issue.id.toUpperCase() === target.key
    }
    const repo = repositoryOf(scope.worktreeId)
    if (!repo) {
      return false
    }
    if (target.kind === 'pr') {
      const item = await lookupGitHubWorkItemForSource({
        repoPath: repo.path,
        repoId: repo.id,
        sourceContext: buildTaskSourceContextFromRepo({
          provider: 'github',
          projectId: getProjectIdentityKey(repo),
          repo
        }),
        number: target.number,
        type: 'pr'
      })
      if (item?.type !== 'pr' || item.number !== target.number) {
        return false
      }
      pullRequests.set(target.number, item)
      return true
    }
    const compare = await getRuntimeGitCommitCompare(
      {
        target: owner,
        worktreeId: scope.worktreeId,
        worktreePath: scope.worktreePath,
        connectionId: getConnectionId(scope.worktreeId) ?? undefined
      },
      target.rev
    )
    if (compare.summary.status !== 'ready') {
      return false
    }
    commits.set(target.rev, compare)
    return true
  }

  return {
    async resolveChips(targets) {
      const found: Record<string, boolean> = {}
      await Promise.all(
        targets.map(async (target, index) => {
          const key = nativeChatChipKey(target)
          try {
            found[key] = index < MAX_LOOKUPS_PER_BATCH && (await resolveOne(target))
          } catch (error) {
            if (isHostAnswer(error)) {
              found[key] = false
            }
          }
        })
      )
      return found
    },
    openChip(target) {
      const state = useAppStore.getState()
      if (target.kind === 'issue') {
        const page = issuesPageData(scope)
        const retained = state.retainIssuesTarget(page.target, page.environmentId, 'full')
        state.selectIssue(retained.key, target.key)
        state.openIssuesPage(page)
        // the page retains its own target on mount; the selection survives this release
        retained.release()
        return
      }
      if (target.kind === 'pr') {
        const item = pullRequests.get(target.number)
        const repo = repositoryOf(scope.worktreeId)
        if (item && repo) {
          state.openTaskPage({
            taskSource: 'github',
            preselectedRepoId: repo.id,
            openGitHubWorkItem: { ...item, repoId: repo.id }
          })
        }
        return
      }
      const compare = commits.get(target.rev)
      if (compare) {
        state.openCommitAllDiffs(
          scope.worktreeId,
          scope.worktreePath,
          compare.summary,
          compare.entries,
          compare.summary.compareRef
        )
      }
    }
  }
}
