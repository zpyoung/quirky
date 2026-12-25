import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitFolderScmMutation } from '../../../src/shared/git-graph-types'
import type { GitPausedOperation } from '../../../src/shared/git-paused-operation'
import { GIT_WRITE_RPC_TIMEOUT_MS } from '../../../src/shared/git-write-rpc-timeout'
import type { RpcClient } from '../transport/rpc-client'
import { mobileFolderScmWrite, mobileScmRead, type MobileScmResult } from './mobile-scm-operations'

type RepositoryMetadata = {
  repositoryPath: string
  client: RpcClient
  reload: number
  branches: Extract<MobileScmResult, { kind: 'branches' }>
  operation: GitPausedOperation | null
}

export function useMobileFolderScm({
  client,
  folderWorkspaceId,
  repositoryPath,
  enabled,
  reload,
  refresh
}: {
  client: RpcClient | null
  folderWorkspaceId: string
  repositoryPath: string | null
  enabled: boolean
  reload: number
  refresh: () => void
}) {
  const [metadata, setMetadata] = useState<RepositoryMetadata | null>(null)
  const [error, setError] = useState<{ repositoryPath: string; message: string } | null>(null)
  const writing = useRef(false)
  const [busy, setBusy] = useState(false)
  const current =
    metadata?.repositoryPath === repositoryPath &&
    metadata.client === client &&
    metadata.reload === reload
      ? metadata
      : null

  useEffect(() => {
    if (!client || !repositoryPath || !enabled) {
      return
    }
    let active = true
    const target = { folderWorkspaceId, repositoryPath }
    void Promise.all([
      mobileScmRead.request(client, { target, command: { kind: 'branches' } }),
      mobileScmRead.request(client, { target, command: { kind: 'paused-operation' } })
    ])
      .then(([branchesReply, operationReply]) => {
        const branches = mobileScmRead.interpret(branchesReply)
        const paused = mobileScmRead.interpret(operationReply)
        if (active && branches.kind === 'branches' && paused.kind === 'paused-operation') {
          setMetadata({ repositoryPath, client, reload, branches, operation: paused.operation })
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError({
            repositoryPath,
            message: err instanceof Error ? err.message : 'Could not load repository controls.'
          })
        }
      })
    return () => {
      active = false
    }
  }, [client, enabled, folderWorkspaceId, reload, repositoryPath])

  const run = useCallback(
    async (command: GitFolderScmMutation): Promise<boolean> => {
      if (!client || !repositoryPath || !enabled || !current || writing.current) {
        return false
      }
      writing.current = true
      setBusy(true)
      setError(null)
      try {
        const reply = await mobileFolderScmWrite.request(
          client,
          {
            target: { folderWorkspaceId, repositoryPath },
            command
          },
          { timeoutMs: GIT_WRITE_RPC_TIMEOUT_MS }
        )
        mobileFolderScmWrite.interpret(reply)
        return true
      } catch (err) {
        setError({
          repositoryPath,
          message: err instanceof Error ? err.message : 'Source Control action failed.'
        })
        return false
      } finally {
        writing.current = false
        setBusy(false)
        refresh()
      }
    },
    [client, current, enabled, folderWorkspaceId, refresh, repositoryPath]
  )

  return {
    metadata: current,
    busy,
    run,
    error: error?.repositoryPath === repositoryPath ? error.message : null
  }
}
