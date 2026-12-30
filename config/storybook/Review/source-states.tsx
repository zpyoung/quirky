import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { fn } from 'storybook/test'
import { FolderSourceControlCard } from '@/components/right-sidebar/folder-source-control-card'
import type { ScmClient } from '@/runtime/runtime-scm-client'
import type { GitScmReply } from '../../../src/shared/git-graph-types'
import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import { installReviewRuntime, repositoryPath, reviewBranch, workingChanges } from './source-data'

const folderClient: ScmClient = {
  owner: { kind: 'local' },
  scope: { folderWorkspaceId: 'storybook-review-folder', repositoryPath }
}

export function ReviewApiScope({
  install,
  children
}: {
  install: () => () => void
  children: ReactNode
}) {
  const [ready, setReady] = useState(false)
  return (
    <>
      {ready ? children : null}
      <ReviewApiLifecycle install={install} onReady={setReady} />
    </>
  )
}

// Keep this sibling last so the story's passive unmount (including RPC aborts)
// can still use the fixture before it is restored.
function ReviewApiLifecycle({
  install,
  onReady
}: {
  install: () => () => void
  onReady: (ready: boolean) => void
}) {
  useEffect(() => {
    const restore = install()
    onReady(true)
    return restore
  }, [install, onReady])
  return null
}

export function FolderRepository({
  initialFailure = false,
  busy = false,
  empty = false
}: {
  initialFailure?: boolean
  busy?: boolean
  empty?: boolean
}) {
  const install = useCallback(() => {
    let failOnce = initialFailure
    let entries = empty ? [] : [...workingChanges]
    return installReviewRuntime(async ({ method, params }) => {
      const command =
        params && typeof params === 'object' && 'command' in params ? params.command : null
      const target =
        params && typeof params === 'object' && 'target' in params ? params.target : null
      if (
        !(
          target &&
          typeof target === 'object' &&
          'folderWorkspaceId' in target &&
          target.folderWorkspaceId === 'storybook-review-folder'
        )
      ) {
        throw new Error(`Unexpected Storybook RPC target for ${method}`)
      }
      if (!command || typeof command !== 'object' || !('kind' in command)) {
        throw new Error(`Missing Storybook Git command for ${method}`)
      }
      let result: GitScmReply
      if (method === 'git.scm' && command.kind === 'status') {
        if (busy) {
          return new Promise(() => undefined)
        }
        const readError = failOnce ? 'Permission denied reading the repository index.' : undefined
        failOnce = false
        result = {
          kind: 'status',
          status: {
            entries: readError ? [] : entries,
            branch: reviewBranch,
            conflictOperation: 'unknown',
            readError
          }
        }
      } else if (method === 'git.scm' && command.kind === 'branches') {
        result = {
          kind: 'branches',
          current: reviewBranch,
          local: [reviewBranch, 'main'],
          remote: []
        }
      } else if (method === 'git.scmMutate' && command.kind === 'commit') {
        entries = entries.filter((entry) => entry.area !== 'staged')
        result = { kind: 'done' }
      } else if (
        method === 'git.scmMutate' &&
        (command.kind === 'stage' || command.kind === 'unstage') &&
        'filePath' in command
      ) {
        entries = entries.map((entry): GitStatusEntry =>
          entry.path === command.filePath
            ? {
                ...entry,
                area:
                  command.kind === 'stage'
                    ? 'staged'
                    : entry.status === 'untracked'
                      ? 'untracked'
                      : 'unstaged'
              }
            : entry
        )
        result = { kind: 'done' }
      } else {
        throw new Error(`Unexpected Storybook RPC method: ${method}`)
      }
      return { id: 'storybook-review-folder', ok: true, result, _meta: { runtimeId: 'storybook' } }
    })
  }, [busy, empty, initialFailure])
  return (
    <ReviewApiScope key={`${initialFailure}-${busy}-${empty}`} install={install}>
      <FolderSourceControlCard
        client={folderClient}
        label="Signal Desktop"
        path={repositoryPath}
        onGraph={fn()}
      />
    </ReviewApiScope>
  )
}
