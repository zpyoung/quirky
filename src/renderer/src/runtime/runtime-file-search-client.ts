import { throwIfSignalAborted } from '../../../shared/abort-signal-reason'
import type { SearchOptions, SearchResult } from '../../../shared/code-search-types'
import type { RuntimeFileListResult } from '../../../shared/runtime-types'
import {
  buildExcludePathPrefixes,
  shouldExcludeQuickOpenRelPath
} from '../../../shared/quick-open-filter'
import type { RuntimeFileOperationArgs } from './runtime-file-client-types'
import {
  createEmptyRuntimeFileSearchResult,
  getRuntimeFileSearchRejectedField
} from './runtime-file-search-bounds'
import {
  hasCachedLegacyQuickOpenInventory,
  searchLegacyQuickOpenInventory,
  validateLegacyQuickOpenRecentCandidates
} from './runtime-legacy-quick-open-inventory'
import { callRuntimeRpc } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'

const QUICK_OPEN_REMOTE_UPDATE_REQUIRED_MESSAGE =
  'Quick Open search requires a newer paired Quirky host. Update the remote host and reconnect.'

export async function searchRuntimeFiles(
  context: RuntimeFileOperationArgs,
  options: SearchOptions,
  signal?: AbortSignal
): Promise<SearchResult> {
  throwIfSignalAborted(signal)
  if (getRuntimeFileSearchRejectedField(options)) {
    return createEmptyRuntimeFileSearchResult()
  }
  if (!context.worktreeId) {
    throw new Error('Searching files needs a workspace.')
  }
  const { rootPath: _rootPath, ...runtimeOptions } = options
  return callRuntimeRpc<SearchResult>(
    context.target,
    'files.search',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...runtimeOptions },
    { timeoutMs: 15_000, signal }
  )
}

export async function listRuntimeFiles(
  context: RuntimeFileOperationArgs,
  args: {
    rootPath: string
    candidatePaths?: string[]
    includeIgnored?: boolean
    allowLegacyIncludeIgnored?: boolean
    followSymlinks?: boolean
    excludePaths?: string[]
    // Why: naming the cap is what makes a full page readable as "there is more". The host returns
    // the whole listing when no limit is named, so a caller that never states one cannot tell a
    // bound from a total.
    maxResults?: number
    /** This machine's own workspaces only; SSH and runtime hosts list unfiltered. */
    nameFilter?: string
    signal?: AbortSignal
  }
): Promise<string[]> {
  const target = context.target
  if (!context.worktreeId) {
    throw new Error('Listing files needs a workspace.')
  }
  let includeIgnored = args.includeIgnored
  // this machine's runtime is this build; only a paired host can predate an option
  if (
    target.kind === 'environment' &&
    (includeIgnored === false || args.followSymlinks || args.candidatePaths !== undefined)
  ) {
    const capability = await callRuntimeRpc<RuntimeFileListResult>(
      target,
      'files.searchPaths',
      {
        worktree: toRuntimeWorktreeSelector(context.worktreeId),
        query: '',
        limit: 1,
        mode: 'quick-open'
      },
      { timeoutMs: 5_000, signal: args.signal }
    ).catch((error: unknown) => {
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        return null
      }
      throw error
    })
    if (
      includeIgnored === false &&
      args.allowLegacyIncludeIgnored &&
      (capability?.quickOpenSearchVersion ?? 0) < 2
    ) {
      includeIgnored = undefined
    }
    if (
      !(
        typeof capability?.quickOpenSearchVersion === 'number' &&
        capability.quickOpenSearchVersion >= (args.candidatePaths === undefined ? 2 : 3)
      )
    ) {
      if (args.candidatePaths !== undefined && includeIgnored !== false && !args.followSymlinks) {
        return validateLegacyQuickOpenRecentCandidates({
          target,
          worktreeSelector: toRuntimeWorktreeSelector(context.worktreeId),
          worktreePath: context.worktreePath,
          excludePaths: args.excludePaths,
          candidatePaths: args.candidatePaths,
          signal: args.signal
        })
      }
      if (includeIgnored === false || args.followSymlinks) {
        throw new Error('Update the remote host to use Quick Open listing options.')
      }
    }
  }
  return callRuntimeRpc<string[]>(
    target,
    'files.listAll',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(args.candidatePaths === undefined ? {} : { candidatePaths: args.candidatePaths }),
      ...(includeIgnored === undefined ? {} : { includeIgnored }),
      ...(args.followSymlinks === undefined ? {} : { followSymlinks: args.followSymlinks }),
      ...(args.nameFilter && target.kind === 'local' && !context.connectionId
        ? { nameFilter: args.nameFilter }
        : {}),
      excludePaths: args.excludePaths,
      // Optional on the host schema since #17954; an older host strips it and keeps its own default.
      ...(args.maxResults === undefined ? {} : { maxResults: args.maxResults })
    },
    { timeoutMs: 15_000, ...(args.signal === undefined ? {} : { signal: args.signal }) }
  )
}

export async function searchRuntimeFilePaths(
  context: RuntimeFileOperationArgs,
  args: {
    query: string
    limit?: number
    includeIgnored?: boolean
    allowLegacyIncludeIgnored?: boolean
    followSymlinks?: boolean
    excludePaths?: string[]
    signal?: AbortSignal
  }
): Promise<{ files: string[]; truncated: boolean }> {
  const target = context.target
  if (target.kind !== 'environment' || !context.worktreeId) {
    return { files: [], truncated: false }
  }
  const worktreeSelector = toRuntimeWorktreeSelector(context.worktreeId)
  const limit = args.limit ?? 32
  const searchLegacy = () =>
    searchLegacyQuickOpenInventory({
      target,
      worktreeSelector,
      query: args.query,
      limit,
      worktreePath: context.worktreePath,
      excludePaths: args.excludePaths,
      signal: args.signal
    })
  const searchLegacyOrRequireUpdate = async () => {
    try {
      return await searchLegacy()
    } catch (error) {
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        throw new Error(QUICK_OPEN_REMOTE_UPDATE_REQUIRED_MESSAGE)
      }
      throw error
    }
  }
  if (
    args.includeIgnored !== false &&
    !args.followSymlinks &&
    hasCachedLegacyQuickOpenInventory(target, worktreeSelector, context.worktreePath)
  ) {
    return searchLegacy()
  }
  let result: RuntimeFileListResult
  try {
    result = await callRuntimeRpc<RuntimeFileListResult>(
      target,
      'files.searchPaths',
      {
        worktree: worktreeSelector,
        query: args.query,
        limit,
        excludePaths: args.excludePaths,
        ...(args.includeIgnored === undefined ? {} : { includeIgnored: args.includeIgnored }),
        ...(args.followSymlinks === undefined ? {} : { followSymlinks: args.followSymlinks }),
        ...(args.allowLegacyIncludeIgnored ? { allowLegacyIncludeIgnored: true } : {}),
        mode: 'quick-open'
      },
      { timeoutMs: 15_000, ...(args.signal === undefined ? {} : { signal: args.signal }) }
    )
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      if (
        (args.includeIgnored === false && !args.allowLegacyIncludeIgnored) ||
        args.followSymlinks
      ) {
        throw new Error('Update the remote host to use Quick Open listing options.')
      }
      return searchLegacyOrRequireUpdate()
    }
    throw error
  }
  if (
    ((args.includeIgnored === false && !args.allowLegacyIncludeIgnored) || args.followSymlinks) &&
    (result.quickOpenSearchVersion ?? 0) < 2
  ) {
    throw new Error('Update the remote host to use Quick Open listing options.')
  }
  if (args.excludePaths?.length && (result.quickOpenSearchVersion ?? 0) < 1) {
    return searchLegacyOrRequireUpdate()
  }
  const excludePrefixes = buildExcludePathPrefixes(
    context.worktreePath ?? result.rootPath,
    args.excludePaths
  )
  return {
    files: result.files
      .map((entry) => entry.relativePath)
      .filter((relativePath) => !shouldExcludeQuickOpenRelPath(relativePath, excludePrefixes)),
    truncated: result.truncated
  }
}
