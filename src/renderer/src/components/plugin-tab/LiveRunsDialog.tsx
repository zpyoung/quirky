import { useMemo, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { openNeedsYouTab } from '@/components/needs-you/open-needs-you-tab'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useNow } from '@/hooks/use-now'
import { useWindowStreamVisible } from '@/hooks/use-window-stream-visibility'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { usePairedLiveResource } from '@/runtime/use-paired-live-resource'
import { useWorktreeRuntimeTarget } from '@/runtime/use-worktree-runtime-target'
import { useAppStore } from '@/store'
import {
  readRecentRuns,
  readRunDelivery,
  recentRunsTarget,
  runDeliveryTarget,
  type RecentRun
} from '../../../../shared/plugins/live-run-view'
import {
  describeFollowing,
  describeRecentRun,
  describeRevision,
  describeRunDelivery,
  runHeadline,
  type LiveRunRow
} from '../../../../shared/plugins/live-run-wording'
import type { PairedResourceState } from '../../../../shared/plugins/paired-resource-follower'

const FRESHNESS_CHECK_MS = 15_000

/** The runs of one paired host's project, followed live and read-only. */
export default function LiveRunsDialog(): React.JSX.Element | null {
  const modalData = useAppStore((state) => state.modalData)
  const closeModal = useAppStore((state) => state.closeModal)
  const workspace = typeof modalData.worktreeId === 'string' ? modalData.worktreeId : null
  const host = useWorktreeRuntimeTarget(workspace)
  if (!workspace || host?.kind !== 'environment') {
    return null
  }
  return (
    <Dialog open onOpenChange={(open) => !open && closeModal()}>
      <DialogContent className="sm:max-w-md" scrollable>
        <LiveRuns
          key={`${host.environmentId}\n${workspace}`}
          environmentId={host.environmentId}
          workspace={workspace}
          onOpenNeedsYou={() => {
            closeModal()
            openNeedsYouTab()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

type Followed = {
  environmentId: string
  workspace: string
  onOpenNeedsYou: () => void
}

function LiveRuns({ environmentId, workspace, onOpenNeedsYou }: Followed): React.JSX.Element {
  const [openRun, setOpenRun] = useState<string | null>(null)
  const [leftRun, setLeftRun] = useState<string | null>(null)
  const active = useWindowStreamVisible()
  const now = useNow(FRESHNESS_CHECK_MS)
  const target = useMemo(() => recentRunsTarget(workspace), [workspace])
  const state = usePairedLiveResource(environmentId, target, active)
  const { notice, canShow } = describeFollowing(state, now, translate)
  const view = state && 'view' in state ? state.view : null
  const runs = canShow && view ? readRecentRuns(view) : null
  const run = runs?.find(({ runId }) => runId === openRun)

  return (
    <>
      <div className="flex min-w-0 flex-col gap-1 pr-6">
        <DialogTitle className="break-words">
          {run?.pipelineName || translate('components.pluginTab.liveRun.title', 'Pipeline runs')}
        </DialogTitle>
        <DialogDescription>
          {translate(
            'components.pluginTab.liveRun.description',
            'Live from the computer, read-only.'
          )}
        </DialogDescription>
      </div>
      {openRun ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            autoFocus
            onClick={() => {
              setLeftRun(openRun)
              setOpenRun(null)
            }}
          >
            <ChevronLeft />
            {translate('components.pluginTab.liveRun.back', 'All runs')}
          </Button>
          <RunDetails
            key={openRun}
            environmentId={environmentId}
            workspace={workspace}
            runId={openRun}
            summary={run}
            active={active}
            now={now}
            onOpenNeedsYou={onOpenNeedsYou}
          />
        </>
      ) : (
        <div className="min-w-0">
          <Status notice={notice} />
          {runs && runs.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {runs.map((recent) => (
                <li key={recent.runId}>
                  <Button
                    variant="ghost"
                    className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal text-left"
                    autoFocus={recent.runId === leftRun}
                    onClick={() => setOpenRun(recent.runId)}
                  >
                    <span className="max-w-full break-words">
                      {recent.pipelineName || recent.runId}
                    </span>
                    <span className="max-w-full break-words text-xs font-normal text-muted-foreground">
                      {describeRecentRun(recent, translate)}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {runs?.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {translate('components.pluginTab.liveRun.empty', 'No runs in this project yet.')}
            </p>
          ) : null}
        </div>
      )}
    </>
  )
}

function RunDetails({
  environmentId,
  workspace,
  runId,
  summary,
  active,
  now,
  onOpenNeedsYou
}: Followed & {
  runId: string
  /** What the list still says about this run, for a host that can't send its details. */
  summary: RecentRun | undefined
  active: boolean
  now: number
}): React.JSX.Element {
  const target = useMemo(() => runDeliveryTarget(workspace, runId), [workspace, runId])
  const state = usePairedLiveResource(environmentId, target, active)
  const { notice, canShow } = describeFollowing(state, now, translate)
  const shown = canShow ? shownRun(state) : null
  const pending = shown ? shown.run.pendingDecision : summary?.pendingDecision
  return (
    <div className="min-w-0">
      <Status notice={notice} headline={shown && runHeadline(shown.run, translate)} />
      {shown ? (
        <>
          <Rows rows={describeRunDelivery(shown.run, translate)} />
          <p className="pt-3 text-xs text-muted-foreground">
            {describeRevision(
              shown.run,
              new Date(shown.readAt).toLocaleTimeString(getIntlLocale()),
              translate
            )}
          </p>
        </>
      ) : summary ? (
        <p className="text-sm">{describeRecentRun(summary, translate)}</p>
      ) : null}
      {pending ? (
        <Button size="sm" className="mt-4" onClick={onOpenNeedsYou}>
          {translate('components.pluginTab.liveRun.openNeedsYou', 'Open Needs you')}
        </Button>
      ) : null}
    </div>
  )
}

function shownRun(state: PairedResourceState | null) {
  if (!state || !('view' in state) || !state.view) {
    return null
  }
  const run = readRunDelivery(state.view)
  return run && { run, readAt: state.view.freshness.observedAt - state.clockOffset }
}

const TONES: Record<NonNullable<LiveRunRow['tone']>, string> = {
  neutral: '',
  good: 'text-status-success-foreground',
  warn: 'text-status-warning-foreground',
  bad: 'text-destructive'
}

const Rows = ({ rows }: { rows: readonly LiveRunRow[] }) => (
  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
    {rows.map(({ label, lines, tone = 'neutral' }) => (
      <div key={label} className="contents">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="min-w-0 break-words">
          {lines.map(({ text }, index) => (
            <p key={index} className={index === 0 ? TONES[tone] : undefined}>
              {text}
            </p>
          ))}
        </dd>
      </div>
    ))}
  </dl>
)

/** Read out only when its text changes, so rows that only count up stay quiet. */
const Status = ({ notice, headline }: { notice: string | null; headline?: string | null }) => (
  <div role="status">
    {headline ? <p className="sr-only">{headline}</p> : null}
    {notice ? <p className="pb-3 text-sm text-muted-foreground">{notice}</p> : null}
  </div>
)
