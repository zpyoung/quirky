import { useEffect, useRef, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import type { GitScmOperation } from '../../../../shared/git-graph-types'
import type { GitStatusResult } from '../../../../shared/git-status-types'
import { ScmBranchPicker } from './scm-branches/scm-branch-picker'
import { ScmDiffPreview, type ScmDiffRequest } from '../editor/git-graph/scm-diff-preview'

export function FolderSourceControlCard({
  client,
  label,
  path,
  onGraph,
  onDetach
}: {
  client: ScmClient
  label: string
  path: string
  onGraph: () => void
  onDetach?: () => Promise<void>
}): React.JSX.Element {
  const [status, setStatus] = useState<GitStatusResult>()
  const [readError, setReadError] = useState<string>()
  const [mutationError, setMutationError] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [message, setMessage] = useState('')
  const [diff, setDiff] = useState<ScmDiffRequest>()
  const reload = (): void => setRefresh((value) => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    const read = async (): Promise<void> => {
      try {
        const reply = await callScm(client, { kind: 'status' }, controller.signal)
        if (!controller.signal.aborted && reply.kind === 'status') {
          setStatus(reply.status)
          setReadError(reply.status.readError)
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setReadError(failure instanceof Error ? failure.message : String(failure))
        }
      }
    }
    void read()
    const interval = setInterval(() => {
      if (!document.hidden && !busyRef.current) {
        void read()
      }
    }, 15_000)
    return () => {
      clearInterval(interval)
      controller.abort()
    }
  }, [client, refresh])

  const mutate = async (command: GitScmOperation | (() => Promise<void>)): Promise<void> => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setMutationError(undefined)
    try {
      if (typeof command === 'function') {
        await command()
      } else {
        await callScm(client, command)
        if (command.kind === 'commit') {
          setMessage('')
        }
        reload()
      }
    } catch (failure) {
      setMutationError(failure instanceof Error ? failure.message : String(failure))
      reload()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const entries = status?.entries ?? []
  const canCommit = Boolean(
    entries.some((entry) => entry.area === 'staged') && message.trim() && !readError
  )
  return (
    <Card className="gap-2 p-3" data-testid="folder-source-control-repository">
      <div className="flex min-w-0 items-center justify-between gap-1">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium">{label}</h3>
          <p className="truncate font-mono text-2xs text-muted-foreground" title={path}>
            {path}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon-xs" variant="ghost" aria-label="Open Git Graph" onClick={onGraph}>
                <GitBranch />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open Git Graph</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Refresh repository"
                onClick={reload}
              >
                <RefreshCw />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Refresh repository</TooltipContent>
          </Tooltip>
        </div>
      </div>
      {status && !readError && (
        <div className="flex min-w-0 items-center justify-between gap-1">
          <ScmBranchPicker
            client={client}
            label={status.branch?.replace(/^refs\/heads\//, '') ?? 'Detached HEAD'}
            onChanged={reload}
            disabled={busy}
          />
          <span className="shrink-0 text-xs text-muted-foreground">
            {status.didHitLimit ? `${entries.length}+` : entries.length} changes
          </span>
        </div>
      )}
      {!status && !readError && (
        <p role="status" className="text-xs text-muted-foreground">
          Loading changes…
        </p>
      )}
      {readError && (
        <p role="alert" className="text-xs text-destructive">
          {readError}
        </p>
      )}
      {mutationError && (
        <p role="alert" className="text-xs text-destructive">
          {mutationError}
        </p>
      )}
      {status && status.conflictOperation !== 'unknown' && (
        <p className="text-xs text-status-warning-foreground">
          {status.conflictOperation} in progress
        </p>
      )}
      {!readError && entries.length > 0 && (
        <ul className="scrollbar-sleek max-h-48 overflow-auto">
          {entries.map((entry) => (
            <li key={`${entry.area}:${entry.path}`} className="flex items-center gap-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1 rounded-sm px-1 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() =>
                  setDiff({
                    kind: 'file-diff',
                    filePath: entry.path,
                    oldPath: entry.oldPath,
                    staged: entry.area === 'staged'
                  })
                }
              >
                <span className="min-w-0 flex-1 truncate font-mono" title={entry.path}>
                  {entry.path}
                </span>
                <span className="text-muted-foreground">
                  {entry.area === 'staged' ? 'Staged' : entry.status}
                </span>
              </button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || entry.conflictStatus === 'unresolved'}
                onClick={() =>
                  void mutate({
                    kind: entry.area === 'staged' ? 'unstage' : 'stage',
                    filePath: entry.path
                  })
                }
              >
                {entry.area === 'staged' ? 'Unstage' : 'Stage'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!readError && entries.some((entry) => entry.area === 'staged') && (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault()
            if (canCommit) {
              void mutate({ kind: 'commit', message })
            }
          }}
        >
          <Input
            aria-label={`Commit message for ${label}`}
            placeholder="Commit message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || !canCommit}>
            Commit
          </Button>
        </form>
      )}
      {onDetach && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          className="self-start"
          onClick={() => void mutate(onDetach)}
        >
          Remove from Parent
        </Button>
      )}
      {diff && (
        <ScmDiffPreview
          key={`${diff.kind}:${diff.filePath}`}
          client={client}
          request={diff}
          onClose={() => setDiff(undefined)}
        />
      )}
    </Card>
  )
}
