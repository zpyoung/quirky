import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import { translate } from '@/i18n/i18n'
import type {
  GitGraphCommitAction,
  GitScmHead,
  GitScmReply
} from '../../../../../shared/git-graph-types'
import type { GitHistoryItem } from '../../../../../shared/git-history-types'
import { formatGitHistoryTimestamp } from '../../right-sidebar/source-control/sync/git-history-format'
import { ScmDiffPreview, type ScmDiffRequest } from './scm-diff-preview'

type Details = Extract<GitScmReply, { kind: 'details' }>

export function GitGraphDetails({
  client,
  commit,
  expectedHead,
  onChanged
}: {
  client: ScmClient
  commit: GitHistoryItem
  expectedHead?: GitScmHead
  onChanged: () => void
}): React.JSX.Element {
  const [details, setDetails] = useState<Details>()
  const [error, setError] = useState<string>()
  const [action, setAction] = useState<GitGraphCommitAction>()
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [diff, setDiff] = useState<ScmDiffRequest>()
  useEffect(() => {
    const controller = new AbortController()
    void callScm(client, { kind: 'details', commit: commit.id }, controller.signal)
      .then((reply) => {
        if (!controller.signal.aborted && reply.kind === 'details') {
          setDetails(reply)
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    return () => controller.abort()
  }, [client, commit.id])

  const handleCommitAction = async (): Promise<void> => {
    if (!action || !expectedHead || working) {
      return
    }
    setActionError(undefined)
    setWorking(true)
    try {
      await callScm(client, { kind: 'commit-action', commit: commit.id, action, expectedHead })
      setAction(undefined)
      onChanged()
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setWorking(false)
    }
  }
  const timestamp = formatGitHistoryTimestamp(commit.timestamp)
  const detailError = error ?? details?.compare.summary.errorMessage
  const copy = {
    detach: {
      label: translate('scmGraph.detach', 'Check out commit'),
      title: translate('scmGraph.detachTitle', 'Check out commit?'),
      description: translate(
        'scmGraph.detachDescription',
        'This detaches HEAD without moving the branch.'
      )
    },
    'cherry-pick': {
      label: translate('scmGraph.cherryPick', 'Cherry-pick commit'),
      title: translate('scmGraph.cherryPickTitle', 'Cherry-pick commit?'),
      description: translate(
        'scmGraph.cherryPickDescription',
        'Apply this commit to the branch below.'
      )
    },
    revert: {
      label: translate('scmGraph.revert', 'Revert commit'),
      title: translate('scmGraph.revertTitle', 'Revert commit?'),
      description: translate(
        'scmGraph.revertDescription',
        'Create a new commit undoing these changes on the branch below.'
      )
    }
  }
  return (
    <section
      className="scrollbar-editor max-h-[45%] min-h-24 overflow-auto border-t border-border px-3 py-2"
      aria-label={translate('scmGraph.details', 'Commit details')}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-medium">{commit.subject}</h3>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="xs" disabled={!expectedHead}>
              {translate('scmGraph.actions', 'Commit actions')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                setActionError(undefined)
                setAction('detach')
              }}
            >
              {copy.detach.label}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!expectedHead?.ref || commit.parentIds.length > 1}
              onSelect={() => {
                setActionError(undefined)
                setAction('cherry-pick')
              }}
            >
              {copy['cherry-pick'].label}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!expectedHead?.ref || commit.parentIds.length > 1}
              onSelect={() => {
                setActionError(undefined)
                setAction('revert')
              }}
            >
              {copy.revert.label}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <code className="break-all" title={commit.id}>
          {commit.displayId ?? commit.id}
        </code>
        {commit.author && <span title={commit.authorEmail}>{commit.author}</span>}
        {timestamp && <span>{timestamp}</span>}
      </div>
      {details?.message && details.message !== commit.subject && (
        <p className="mt-2 whitespace-pre-wrap break-words text-xs">{details.message}</p>
      )}
      {detailError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {detailError}
        </p>
      ) : !details ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {translate('scmGraph.loadingFiles', 'Loading changed files…')}
        </p>
      ) : details.compare.entries.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {translate('scmGraph.noFiles', 'No changed files.')}
        </p>
      ) : (
        <ul className="mt-2">
          {details.compare.entries.map((entry) => (
            <li key={entry.path}>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="w-full justify-start px-1 text-left font-normal focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() =>
                  setDiff({
                    kind: 'commit-diff',
                    commit: commit.id,
                    parent: details.compare.summary.parentOid,
                    filePath: entry.path,
                    oldPath: entry.oldPath
                  })
                }
              >
                <span className="truncate font-mono" title={entry.path}>
                  {entry.path}
                </span>
                <span className="text-muted-foreground">{entry.status}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {diff && (
        <ScmDiffPreview
          key={diff.filePath}
          client={client}
          request={diff}
          onClose={() => setDiff(undefined)}
        />
      )}
      {action && expectedHead && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !working) {
              setAction(undefined)
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{copy[action].title}</DialogTitle>
              <DialogDescription>
                {copy[action].description} <code>{commit.displayId}</code> {commit.subject}
                <span className="mt-1 block">
                  {expectedHead.ref
                    ? translate('scmGraph.currentBranch', 'Current branch: {{branch}}', {
                        branch: expectedHead.ref.slice('refs/heads/'.length)
                      })
                    : translate('scmGraph.detachedAt', 'Detached HEAD: {{revision}}', {
                        revision: expectedHead.oid?.slice(0, 7) ?? ''
                      })}
                </span>
              </DialogDescription>
            </DialogHeader>
            {actionError && (
              <p role="alert" className="text-sm text-destructive">
                {actionError}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" disabled={working} onClick={() => setAction(undefined)}>
                {translate('scmGraph.cancel', 'Cancel')}
              </Button>
              <Button disabled={working} onClick={() => void handleCommitAction()}>
                {working ? translate('scmGraph.running', 'Running…') : copy[action].label}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
