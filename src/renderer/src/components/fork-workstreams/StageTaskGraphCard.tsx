import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { WorkstreamStageSummary } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import type {
  CheckpointRecord,
  CheckpointStatus,
  GateRecord,
  GateRecordResult,
  TaskGraphRunState,
  TaskRunRecord,
  TaskSpec,
  TaskStatus
} from '../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'

const K = 'components.fork-workstreams.pipelines.stageSheet'

type Tone = 'working' | 'waiting' | 'done' | 'failed' | 'idle'

const TONE_DOT: Record<Tone, string> = {
  working: 'bg-agent-working',
  waiting: 'bg-agent-question',
  done: 'bg-agent-done',
  failed: 'bg-agent-failed',
  idle: 'bg-muted-foreground'
}

function StatusBadge({ tone, label }: { tone: Tone; label: string }): React.JSX.Element {
  return (
    <Badge variant="outline">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${TONE_DOT[tone]}`} />
      {label}
    </Badge>
  )
}

const shortSha = (sha: string): string => sha.slice(0, 7)

/** Counts and depth derived from the task specs; cycles are cut so a bad graph cannot hang the sheet. */
export function taskGraphShape(tasks: TaskSpec[]): {
  dependencies: number
  orderings: number
  criticalPath: number
  peakWidth: number
} {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const depthById = new Map<string, number>()
  const depthOf = (id: string, trail: Set<string>): number => {
    const known = depthById.get(id)
    const task = byId.get(id)
    if (known !== undefined || !task || trail.has(id)) {
      return known ?? 0
    }
    trail.add(id)
    const parents = [...task.dependsOn, ...task.orderAfter]
    const depth = 1 + Math.max(0, ...parents.map((parent) => depthOf(parent, trail)))
    trail.delete(id)
    depthById.set(id, depth)
    return depth
  }
  const perLevel = new Map<number, number>()
  for (const task of tasks) {
    const depth = depthOf(task.id, new Set())
    perLevel.set(depth, (perLevel.get(depth) ?? 0) + 1)
  }
  return {
    dependencies: tasks.reduce((sum, task) => sum + task.dependsOn.length, 0),
    orderings: tasks.reduce((sum, task) => sum + task.orderAfter.length, 0),
    criticalPath: Math.max(0, ...perLevel.keys()),
    peakWidth: Math.max(0, ...perLevel.values())
  }
}

function taskStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'pending':
      return translate(`${K}.tgStatusPending`, 'pending')
    case 'running':
      return translate(`${K}.tgStatusRunning`, 'running')
    case 'accepted':
      return translate(`${K}.tgStatusAccepted`, 'accepted')
    case 'merged':
      return translate(`${K}.tgStatusMerged`, 'merged')
    case 'superseded':
      return translate(`${K}.tgStatusSuperseded`, 'superseded')
    case 'stopped':
      return translate(`${K}.tgStatusStopped`, 'stopped')
    case 'dropped':
      return translate(`${K}.tgStatusDropped`, 'dropped')
  }
}

function taskTone(status: TaskStatus): Tone {
  switch (status) {
    case 'running':
      return 'working'
    case 'accepted':
    case 'merged':
      return 'done'
    case 'stopped':
      return 'failed'
    case 'pending':
    case 'superseded':
    case 'dropped':
      return 'idle'
  }
}

function checkpointStatusLabel(status: CheckpointStatus): string {
  switch (status) {
    case 'open':
      return translate(`${K}.tgCkptOpen`, 'open')
    case 'reviewing':
      return translate(`${K}.tgCkptReviewing`, 'reviewing')
    case 'fixing':
      return translate(`${K}.tgCkptFixing`, 'fixing')
    case 'closed':
      return translate(`${K}.tgCkptClosed`, 'closed')
    case 'blocked':
      return translate(`${K}.tgCkptBlocked`, 'blocked')
  }
}

function checkpointTone(status: CheckpointStatus): Tone {
  switch (status) {
    case 'open':
      return 'idle'
    case 'reviewing':
    case 'fixing':
      return 'working'
    case 'closed':
      return 'done'
    case 'blocked':
      return 'failed'
  }
}

function gateResultLabel(result: GateRecordResult): string {
  switch (result) {
    case 'running':
      return translate(`${K}.tgGateRunning`, 'running')
    case 'passed':
      return translate(`${K}.tgGatePassed`, 'passed')
    case 'failed':
      return translate(`${K}.tgGateFailed`, 'failed')
    case 'check-error':
      return translate(`${K}.tgGateCheckError`, 'check error')
  }
}

function gateTone(result: GateRecordResult): Tone {
  switch (result) {
    case 'running':
      return 'working'
    case 'passed':
      return 'done'
    case 'failed':
    case 'check-error':
      return 'failed'
  }
}

function latestGateFor(gates: GateRecord[], memberKey: string): GateRecord | null {
  return gates.toReversed().find((gate) => gate.memberKey === memberKey) ?? null
}

function gateMemberKeys(graph: TaskGraphRunState): string[] {
  return [...new Set([...Object.keys(graph.greenByMember), ...graph.gates.map((g) => g.memberKey)])]
}

function scopeSummary(files: string[]): string {
  if (files.length === 0) {
    return ''
  }
  return files.length === 1
    ? files[0]
    : translate(`${K}.tgScopeMore`, '{{first}} +{{more}} more', {
        first: files[0],
        more: files.length - 1
      })
}

function taskDetail(record: TaskRunRecord | undefined): { text: string; testId: string } | null {
  if (!record) {
    return null
  }
  if (record.status === 'stopped') {
    return { text: record.stopReason ?? '', testId: 'task-detail-stopped' }
  }
  if (record.heldBy.length > 0) {
    return {
      text: translate(`${K}.tgHeld`, 'held · checkpoint {{ids}}', {
        ids: record.heldBy.join(', ')
      }),
      testId: 'task-detail-held'
    }
  }
  if (record.waitingForSlotSince) {
    return {
      text: translate(`${K}.tgSlotWait`, 'ready · waiting for a slot'),
      testId: 'task-detail-slot'
    }
  }
  return null
}

function TaskRow({
  task,
  record
}: {
  task: TaskSpec
  record: TaskRunRecord | undefined
}): React.JSX.Element {
  const status = record?.status ?? 'pending'
  const isHeld = status === 'pending' && (record?.heldBy.length ?? 0) > 0
  const isReady = status === 'pending' && !isHeld && !!record?.waitingForSlotSince
  const detail = taskDetail(record)
  const scope = scopeSummary(task.scopeFiles)
  return (
    <div data-testid={`task-row-${task.id}`} className="space-y-1 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium text-foreground">{task.title}</span>
        <StatusBadge
          tone={isHeld || isReady ? 'waiting' : taskTone(status)}
          label={
            isHeld
              ? translate(`${K}.tgStatusHeld`, 'held')
              : isReady
                ? translate(`${K}.tgStatusReady`, 'ready')
                : taskStatusLabel(status)
          }
        />
      </div>
      <div className="flex flex-wrap gap-x-2 text-muted-foreground">
        <span className="font-mono">{task.id}</span>
        {scope ? <span className="font-mono">{scope}</span> : null}
        {record && record.attempt > 0 ? (
          <span>
            {translate(`${K}.tgAttempt`, 'attempt {{attempt}}', { attempt: record.attempt })}
          </span>
        ) : null}
        {detail ? <span data-testid={detail.testId}>{detail.text}</span> : null}
      </div>
    </div>
  )
}

function CheckpointRow({ checkpoint }: { checkpoint: CheckpointRecord }): React.JSX.Element {
  return (
    <div data-testid={`checkpoint-row-${checkpoint.id}`} className="space-y-1 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono font-medium text-foreground">{checkpoint.id}</span>
        <StatusBadge
          tone={checkpointTone(checkpoint.status)}
          label={checkpointStatusLabel(checkpoint.status)}
        />
      </div>
      <div className="flex flex-wrap gap-x-2 text-muted-foreground">
        <span>
          {translate(`${K}.tgCovers`, 'covers {{ids}}', { ids: checkpoint.covers.join(', ') })}
        </span>
        {checkpoint.holds.length > 0 ? (
          <span>
            {translate(`${K}.tgHolds`, 'holds {{ids}}', { ids: checkpoint.holds.join(', ') })}
          </span>
        ) : null}
      </div>
    </div>
  )
}

function GraphBody({
  graph,
  width,
  stalled
}: {
  graph: TaskGraphRunState
  width: number | null
  stalled: boolean
}): React.JSX.Element {
  const shape = taskGraphShape(graph.tasks)
  const degraded = Object.values(graph.records).some((record) => record.degraded === 'folder')
  return (
    <>
      <p data-testid="task-graph-shape" className="text-muted-foreground">
        {translate(
          `${K}.tgShape`,
          'Tasks {{tasks}} · dependencies {{deps}} · ordering {{orders}} · critical path {{path}} · peak width {{peak}} of {{cap}}',
          {
            tasks: graph.tasks.length,
            deps: shape.dependencies,
            orders: shape.orderings,
            path: shape.criticalPath,
            peak: shape.peakWidth,
            cap: width ?? '–'
          }
        )}
      </p>
      {gateMemberKeys(graph).map((memberKey) => {
        const sha = graph.greenByMember[memberKey]
        const gate = latestGateFor(graph.gates, memberKey)
        return (
          <div
            key={memberKey}
            data-testid={`task-graph-green-${memberKey}`}
            className="flex items-center justify-between gap-2"
          >
            <span className="text-muted-foreground">
              {translate(`${K}.tgGreenHead`, 'Last green · {{member}}', { member: memberKey })}{' '}
              {sha ? (
                <span className="font-mono text-foreground">{shortSha(sha)}</span>
              ) : (
                <span>{translate(`${K}.tgNoGreen`, 'no green yet')}</span>
              )}
            </span>
            {gate ? (
              <StatusBadge tone={gateTone(gate.result)} label={gateResultLabel(gate.result)} />
            ) : null}
          </div>
        )
      })}
      {degraded ? (
        <div
          role="status"
          data-testid="task-graph-degraded-banner"
          className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-foreground"
        >
          {translate(
            `${K}.tgDegraded`,
            'Degraded: this folder workspace has no worktrees, so tasks run one at a time in place instead of in parallel.'
          )}
        </div>
      ) : null}
      {stalled ? (
        <div
          role="status"
          data-testid="task-graph-stalled-banner"
          className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-foreground"
        >
          {translate(
            `${K}.tgStalled`,
            'Nothing can run: every remaining task is held or stopped. The stage is waiting for your decision.'
          )}
        </div>
      ) : null}
      {graph.tasks.length === 0 ? (
        <p data-testid="task-graph-empty" className="text-muted-foreground">
          {translate(`${K}.tgEmpty`, 'Waiting for the task graph')}
        </p>
      ) : (
        <div data-testid="task-graph-tasks" className="divide-y divide-border">
          {graph.tasks.map((task) => (
            <TaskRow key={task.id} task={task} record={graph.records[task.id]} />
          ))}
        </div>
      )}
      {graph.checkpoints.length > 0 ? (
        <div data-testid="task-graph-checkpoints" className="divide-y divide-border">
          {graph.checkpoints.map((checkpoint) => (
            <CheckpointRow key={checkpoint.id} checkpoint={checkpoint} />
          ))}
        </div>
      ) : null}
    </>
  )
}

/** Task graph progress for a stage detail sheet: shape, tasks, checkpoints, and degraded or stalled state. */
export function StageTaskGraphCard({
  summary,
  decisions
}: {
  summary: WorkstreamStageSummary
  decisions?: readonly Decision[]
}): React.JSX.Element | null {
  const graph = summary.state.taskGraph
  if (!graph) {
    return null
  }
  const stalled = (decisions ?? []).some(
    (decision) =>
      decision.state !== 'settled' &&
      decision.stage?.kind === 'stage-stalled' &&
      decision.stage.stageId === summary.stage.id
  )
  return (
    <Card data-testid="stage-task-graph">
      <CardHeader>
        <CardTitle>{translate(`${K}.tgTitle`, 'Task graph')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-2 text-xs">
          <GraphBody
            graph={graph}
            width={summary.stage.taskGraph?.width ?? null}
            stalled={stalled}
          />
        </div>
      </CardContent>
    </Card>
  )
}
