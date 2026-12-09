import { useMemo, useState } from 'react'
import { ArrowUpRight, Repeat } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/resolve-owner'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import { useWorktreeMap } from '@/store/selectors'
import { parsePaneKey } from '../../../shared/stable-pane-id'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { LOOPS_CHANNELS } from '../../../shared/fork-loops/api'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { loopPill } from './loop-rail-parts'
import { usePairedLoops } from './use-paired-loops'

type LoopRow = { loop: LoopSnapshot; environmentId: string | null }

function revealLoopTab(loop: LoopSnapshot, environmentId: string | null): boolean {
  if (!loop.tab) {
    return false
  }
  const { tabId, paneKey } = loop.tab
  const pane = parsePaneKey(paneKey)
  return revealTerminalPane({
    worktreeId: loop.worktreeId,
    tabId,
    leafId: pane?.leafId ?? null,
    executionHostId: environmentId ? toRuntimeExecutionHostId(environmentId) : null
  })
}

export default function LoopsPanel({ visible }: { visible: boolean }) {
  const loopsById = useAppStore((state) => state.loopsById)
  const worktreeById = useWorktreeMap()
  const worktreeId = useAppStore((state) => state.activeWorktreeId)
  const openLoopSetup = useAppStore((state) => state.openLoopSetup)
  const activeEnvironment = useAppStore((state) => {
    if (!worktreeId) {
      return null
    }
    const owner = runtimeEnvironmentIdForWorkspaceOwner(state, {
      workspaceId: worktreeId,
      hostId: state.activeWorkspaceExecutionHostId ?? undefined
    })
    return owner.kind === 'resolved' ? owner.environmentId : undefined
  })
  const { hostIds, lists } = usePairedLoops(visible)
  const hostReportsLoops =
    activeEnvironment === null
      ? typeof window.api?.loops?.list === 'function'
      : activeEnvironment !== undefined && hostIds.includes(activeEnvironment)
  const waitingOnHost = Boolean(
    activeEnvironment && hostReportsLoops && !lists.has(activeEnvironment)
  )
  const noHostList = Boolean(activeEnvironment && lists.get(activeEnvironment) === null)
  const [opening, setOpening] = useState<string | null>(null)
  const [revealError, setRevealError] = useState<string | null>(null)
  const loops = useMemo(() => {
    const rows: LoopRow[] = Object.values(loopsById).map((loop) => ({ loop, environmentId: null }))
    for (const environmentId of hostIds) {
      for (const loop of lists.get(environmentId) ?? []) {
        rows.push({ loop, environmentId })
      }
    }
    return rows.sort((a, b) => a.loop.name.localeCompare(b.loop.name))
  }, [hostIds, lists, loopsById])

  async function open({ loop, environmentId }: LoopRow, key: string): Promise<void> {
    setRevealError(null)
    if (!loop.detached && revealLoopTab(loop, environmentId)) {
      return
    }
    setOpening(key)
    try {
      const restored = environmentId
        ? await callRuntimeRpc<LoopSnapshot>(
            { kind: 'environment', environmentId },
            LOOPS_CHANNELS.openTab,
            { loopId: loop.id }
          )
        : await window.api.loops.openTab(loop.id)
      if (!revealLoopTab(restored, environmentId)) {
        setRevealError(key)
      }
    } catch {
      setRevealError(key)
    } finally {
      setOpening(null)
    }
  }

  const start =
    hostReportsLoops && worktreeId ? (
      <Button variant="ghost" size="xs" onClick={() => openLoopSetup({ worktreeId })}>
        {translate('appRail.loops.start', 'Start a loop')}
      </Button>
    ) : null
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek" data-loops-tool="">
      {!hostReportsLoops || noHostList ? (
        <p className="px-3 py-2 text-xs text-muted-foreground" role="status">
          {translate('appRail.loops.unsupportedHost', 'This host does not report loops.')}
        </p>
      ) : null}
      {waitingOnHost ? (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          {translate('appRail.loadingTool', 'Loading tool')}
        </p>
      ) : null}
      {loops.length === 0 && hostReportsLoops && !waitingOnHost && !noHostList ? (
        <div className="flex min-h-full items-center justify-center gap-2 px-3 text-xs text-muted-foreground">
          <Repeat className="size-4 shrink-0" />
          <span>{translate('appRail.loops.empty', 'No loops running')}</span>
          {start}
        </div>
      ) : (
        <>
          {loops.length > 0 && start ? (
            <div className="flex justify-end border-b border-border px-2 py-1">{start}</div>
          ) : null}
          <ul>
            {loops.map((row) => {
              const { loop, environmentId } = row
              const key = `${environmentId ?? 'local'}:${loop.id}`
              const { label } = loopPill(loop)
              const worktree = worktreeById.get(loop.worktreeId)
              const ended = loop.state === 'completed' || loop.state === 'stopped'
              return (
                <li key={key} className="border-b border-border last:border-0">
                  <button
                    type="button"
                    onClick={() => void open(row, key)}
                    disabled={opening !== null || (ended && !loop.tab)}
                    className="flex min-h-9 w-full items-center gap-2 px-3 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                  >
                    <Repeat className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium">{loop.name}</span>
                    {worktree ? (
                      <span className="max-w-1/4 truncate text-muted-foreground">
                        {worktree.displayName}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-muted-foreground">{label}</span>
                    <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                      {loop.iterationsCompleted}
                      {loop.config.caps.maxIterations === undefined
                        ? null
                        : `/${loop.config.caps.maxIterations}`}
                    </span>
                    <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                  {revealError === key ? (
                    <p className="px-3 pb-2 text-xs text-destructive" role="alert">
                      {translate(
                        'appRail.loops.revealFailed',
                        'Could not open the loop terminal. Select the loop to retry.'
                      )}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
