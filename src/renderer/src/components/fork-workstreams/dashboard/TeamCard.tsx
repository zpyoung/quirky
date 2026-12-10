import { AgentStateDot, type AgentDotState } from '@/components/AgentStateDot'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import { formatAgentTypeLabel } from '../../../../../shared/agent-type-label'
import type {
  OrchestratorState,
  WorkstreamStalledWorker
} from '../../../../../shared/fork-workstreams/workstream-types'
import { WorkerAutoCloseAction } from './WorkerAutoCloseAction'
import { openWorkstreamSession } from '../workstream-session-navigation'

const DOT_STATE_BY_PHASE: Record<WorkstreamMemberSession['phase'], AgentDotState> = {
  'needs-you': 'waiting',
  working: 'working',
  done: 'done',
  idle: 'idle'
}

const DOT_STATE_BY_ORCHESTRATOR: Record<OrchestratorState, AgentDotState> = {
  running: 'working',
  starting: 'working',
  restarting: 'working',
  stopped: 'idle'
}

function phaseLabel(phase: WorkstreamMemberSession['phase']): string {
  switch (phase) {
    case 'needs-you':
      return translate('components.fork-workstreams.panel.phaseNeedsYou', 'needs you')
    case 'working':
      return translate('components.fork-workstreams.panel.phaseWorking', 'working')
    case 'done':
      return translate('components.fork-workstreams.panel.phaseDone', 'done')
    case 'idle':
      return translate('components.fork-workstreams.panel.phaseIdle', 'idle')
  }
}

/** The orchestrator, with a way to step into it, and the member workers with their live state. */
export function TeamCard({
  orchestratorState,
  workers,
  stalledWorkers,
  onOpenOrchestrator
}: {
  orchestratorState: OrchestratorState
  workers: readonly WorkstreamMemberSession[]
  stalledWorkers?: readonly WorkstreamStalledWorker[]
  onOpenOrchestrator: () => void
}): React.JSX.Element {
  return (
    <Card data-testid="team-card">
      <CardHeader>
        <CardTitle>
          {translate('components.fork-workstreams.dashboard.teamTitle', 'Team')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          <li className="flex items-center gap-2 py-1.5 text-sm" data-testid="team-orchestrator">
            <AgentStateDot state={DOT_STATE_BY_ORCHESTRATOR[orchestratorState]} />
            <span className="min-w-0 flex-1 truncate font-medium">
              {translate('components.fork-workstreams.panel.orchestrator', 'Orchestrator')}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={onOpenOrchestrator}>
              {translate('components.fork-workstreams.dashboard.teamOpen', 'Open')}
            </Button>
          </li>
          {workers.map((worker) => {
            const stalled =
              worker.phase === 'working' &&
              stalledWorkers?.some(
                (entry) => entry.sessionId === worker.sessionId || entry.paneKey === worker.paneKey
              )
            return (
              <li
                key={worker.sessionId}
                className="flex items-center gap-2 py-1.5 text-sm"
                data-testid="team-worker"
              >
                <AgentStateDot state={stalled ? 'waiting' : DOT_STATE_BY_PHASE[worker.phase]} />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{worker.label}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    · {formatAgentTypeLabel(worker.agent)}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {stalled
                    ? translate('components.fork-workstreams.dashboard.teamStalled', 'Stalled')
                    : phaseLabel(worker.phase)}
                </span>
                <WorkerAutoCloseAction worker={worker} />
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => openWorkstreamSession(worker)}
                >
                  {translate('components.fork-workstreams.dashboard.teamOpen', 'Open')}
                </Button>
              </li>
            )
          })}
          {stalledWorkers
            ?.filter(
              (entry) =>
                !workers.some(
                  (worker) =>
                    entry.sessionId === worker.sessionId || entry.paneKey === worker.paneKey
                )
            )
            .map((worker) => (
              <li key={worker.dispatchId} className="flex items-center gap-2 py-1.5 text-sm">
                <AgentStateDot state="waiting" />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {worker.handle ?? worker.dispatchId}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {translate('components.fork-workstreams.dashboard.teamStalled', 'Stalled')}
                </span>
              </li>
            ))}
        </ul>
        {workers.length === 0 && !stalledWorkers?.length ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {translate('components.fork-workstreams.dashboard.teamEmpty', 'No workers yet.')}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}
