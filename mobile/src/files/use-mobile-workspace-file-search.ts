import { useEffect, useState } from 'react'
import { z } from 'zod'
import { getRuntimePathBasename } from '../../../src/shared/cross-platform-path'
import { salvagingArray } from '../../../src/shared/zod-salvage'
import { rankSuggestions } from '../session/mobile-native-chat-autocomplete'
import type { RpcClient } from '../transport/rpc-client'
import { isMobileMethodUnavailableError } from '../transport/mobile-method-unavailable'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { legacyFileListSchema } from './file-explorer-reply-schema'
import { legacyFileListRead } from './mobile-file-explorer-operations'
import { getMobileFileKind, type FileExplorerRow } from './file-tree'

const pathSearch = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-search-paths',
    method: 'files.searchPaths',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workspace-file-names', legacyFileListSchema)
  })
)

const contentSearch = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-search-contents',
    method: 'files.search',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'workspace-file-hits',
      z.looseObject({
        files: salvagingArray(
          z.looseObject({
            relativePath: z.string(),
            matches: salvagingArray(
              z.looseObject({
                line: z.number().int().positive(),
                column: z.number().int().positive(),
                lineContent: z.string()
              })
            )
          })
        ),
        truncated: z.boolean()
      })
    )
  })
)

const FILE_LIMIT = 32
const CONTENT_LIMIT = 100
const readOptions = { timeoutMs: 15_000, failWhenDisconnected: true }

type Result = { rows: FileExplorerRow[]; truncated: boolean }
type SearchState = Result & { error?: string; loading: boolean }
const loading: SearchState = { rows: [], truncated: false, loading: true }

async function searchPaths(client: RpcClient, worktree: string, query: string): Promise<Result> {
  const reply = await pathSearch.request(
    client,
    { worktree, query, limit: FILE_LIMIT },
    readOptions
  )
  const parsed = pathSearch.interpret(reply)
  if (parsed.accepted) {
    return {
      rows: parsed.value.files.map(({ relativePath }) => pathRow(relativePath)),
      truncated: parsed.value.truncated
    }
  }
  if (!reply.ok && !isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    throw new Error(reply.error.message || 'Unable to search file names')
  }
  const legacy = legacyFileListRead.interpret(
    await legacyFileListRead.request(client, { worktree }, readOptions)
  )
  if (!legacy.accepted) {
    throw new Error('Unable to search file names')
  }
  const matches = rankSuggestions(
    legacy.value.files.map(({ relativePath }) => relativePath),
    query.toLowerCase(),
    FILE_LIMIT + 1
  )
  return {
    rows: matches.slice(0, FILE_LIMIT).map(pathRow),
    truncated: legacy.value.truncated || matches.length > FILE_LIMIT
  }
}

function pathRow(relativePath: string): FileExplorerRow {
  return {
    id: `path:${relativePath}`,
    name: getRuntimePathBasename(relativePath),
    relativePath,
    kind: getMobileFileKind(relativePath),
    depth: 0,
    searchResult: true
  }
}

async function searchContents(client: RpcClient, worktree: string, query: string): Promise<Result> {
  const result = contentSearch.interpret(
    await contentSearch.request(client, { worktree, query, maxResults: CONTENT_LIMIT }, readOptions)
  )
  const rows: FileExplorerRow[] = []
  for (const { relativePath, matches } of result.files) {
    for (const { line, column, lineContent } of matches) {
      rows.push({
        kind: 'content-match',
        id: `hit:${relativePath}:${line}:${column}`,
        relativePath,
        line,
        column,
        lineContent
      })
    }
  }
  return { rows, truncated: result.truncated }
}

export function useMobileWorkspaceFileSearch(input: {
  client: RpcClient | null
  worktreeId: string
  query: string
  contents: boolean
  refresh: number
}) {
  const { client, worktreeId, query, contents, refresh } = input
  const generation = client?.getGeneration?.() ?? 0
  const [answer, setAnswer] = useState<{
    client: RpcClient
    key: string
    names?: SearchState
    matches?: SearchState
  }>()
  const key = JSON.stringify([worktreeId, query, contents, generation, refresh])
  useEffect(() => {
    if (!client || !query) {
      return
    }
    let active = true
    const publish = (part: 'names' | 'matches', state: SearchState) => {
      if (active && (client.getGeneration?.() ?? 0) === generation) {
        setAnswer((previous) => ({
          ...(previous?.key === key && previous.client === client ? previous : {}),
          client,
          key,
          [part]: state
        }))
      }
    }
    const run = (part: 'names' | 'matches', search: typeof searchPaths) => {
      void search(client, `id:${worktreeId}`, query).then(
        (result) => publish(part, { ...result, loading: false }),
        (error: unknown) =>
          publish(part, {
            rows: [],
            truncated: false,
            loading: false,
            error: error instanceof Error ? error.message : 'Search failed'
          })
      )
    }
    const timer = setTimeout(() => {
      run('names', searchPaths)
      if (contents) {
        run('matches', searchContents)
      }
    }, 160)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [client, contents, generation, key, query, worktreeId])

  const current = answer?.key === key && answer.client === client ? answer : undefined
  return {
    names: current?.names ?? loading,
    matches: contents ? (current?.matches ?? loading) : null
  }
}
