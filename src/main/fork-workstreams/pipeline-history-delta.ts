import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  MAX_HISTORY_PENDING,
  type HistoryRun,
  type HistoryStage,
  type HistoryState
} from '../../shared/fork-workstreams/pipeline-history'
import type {
  PipelineRun,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

export function historyProject(record: Workstream) {
  if (record.anchorRepoId) {
    return record.anchorRepoId
  }
  const target = record.oneOff
  if (!target || target.hostId !== record.ownerHostId) {
    return null
  }
  const key = target.workspaceKey
  return key.startsWith('worktree:') ? getRepoIdFromWorktreeId(key.slice('worktree:'.length)) : key
}

export function historyDigest(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, node: unknown) => {
        if (node && typeof node === 'object' && !Array.isArray(node)) {
          return Object.fromEntries(
            Object.entries(node).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          )
        }
        return node
      })
    )
    .digest('hex')
}

function identifier(value: string) {
  return /^[\w@.:+-][\w@.:+/-]{0,255}$/.test(value) && !value.includes('..')
    ? value
    : historyDigest(value)
}

function projectStage(
  record: Workstream,
  run: PipelineRun,
  state: StageRunState,
  previous: StageRunState | undefined,
  partial: boolean
): HistoryStage {
  const { stageId, status, attempts, round, openedAt, finishedAt } = state
  const sessions = state.sessions.map((session) => {
    const verdict = state.verdicts.findLast(
      (v) => v.bySessionId === session.sessionId && v.round === (session.round ?? round)
    )
    return {
      attempt: partial ? null : (previous?.attempts ?? attempts) + 1,
      sessionId: identifier(session.sessionId),
      role: session.role,
      round: session.round,
      memberId: session.memberKey ? historyDigest([session.hostId, session.memberKey]) : null,
      agent: identifier(session.agent),
      model: session.model ? identifier(session.model) : null,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      outcome: verdict?.status ?? (session.endedAt ? ('ended' as const) : ('active' as const)),
      usage: []
    }
  })
  const decisions = (record.decisions ?? []).flatMap((d) =>
    d.stage?.pipelineRunId === run.id && d.stage.stageId === stageId
      ? [
          {
            id: identifier(d.id),
            kind: d.stage.kind,
            state: d.state,
            round: d.stage.round,
            at: d.updatedAt,
            by: d.settlement?.by ?? null,
            optionId: d.settlement?.optionId ? identifier(d.settlement.optionId) : null
          }
        ]
      : []
  )
  // Only structured gate codes and test counters are safe to retain from arbitrary command output.
  const checks = state.gateResults.map((g) => {
    const counters =
      g.outputTail?.match(/\b\d{1,6} (?:passed|failed|skipped|pending|errors?)\b/gi)?.slice(-4) ??
      []
    return {
      memberId: historyDigest([g.hostId, g.memberKey]),
      outcome: g.status,
      diagnostic: [g.reason, ...counters].filter(Boolean).join(' · '),
      attempt: attempts,
      round,
      at: run.updatedAt
    }
  })
  return {
    stageId: identifier(stageId),
    status,
    attempts,
    round,
    openedAt,
    finishedAt,
    sessions,
    decisions,
    checks
  }
}

function project(
  record: Workstream,
  run: PipelineRun,
  previous: Workstream | undefined,
  retiredAt: string | null,
  revision: number,
  partial: boolean
): HistoryRun {
  const old = previous?.pipelineRun?.id === run.id ? previous.pipelineRun : undefined
  const status =
    (retiredAt || record.archivedAt) && run.status === 'running' ? 'stopped' : run.status
  const updatedAt = retiredAt ?? record.archivedAt ?? run.updatedAt
  return {
    workstreamId: record.id,
    runId: run.id,
    startedAt: run.appliedAt,
    updatedAt,
    status,
    finishedAt: status === 'running' ? null : run.status === 'running' ? updatedAt : run.updatedAt,
    archivedAt: record.archivedAt,
    coverage: partial ? 'partial' : 'complete',
    revision,
    definition:
      old && previous?.pipelineHistory?.definition
        ? previous.pipelineHistory.definition
        : { kind: 'snapshot', id: historyDigest(run.definition) },
    stages: Object.values(run.stages).flatMap((stage) => {
      const prior = old?.stages[stage.stageId]
      const next = projectStage(record, run, stage, prior, partial)
      if (prior && previous && old && !previous.pipelineHistory?.overflow) {
        const before = projectStage(previous, old, prior, prior, partial)
        next.decisions = next.decisions.filter(
          (d) => !before.decisions.some((v) => isDeepStrictEqual(v, d))
        )
        if (
          isDeepStrictEqual(prior.gateResults, stage.gateResults) &&
          prior.attempts === stage.attempts &&
          !(prior.gateRun && !stage.gateRun)
        ) {
          next.checks = []
        }
        next.sessions = next.sessions.filter(
          (s) => !before.sessions.some((v) => isDeepStrictEqual(v, s))
        )
        if (
          !next.sessions.length &&
          !next.decisions.length &&
          !next.checks.length &&
          before.status === next.status &&
          before.attempts === next.attempts &&
          before.round === next.round &&
          before.openedAt === next.openedAt &&
          before.finishedAt === next.finishedAt
        ) {
          return []
        }
      }
      return [next]
    })
  }
}

export function queueHistory(
  previous: Workstream | undefined,
  record: Workstream,
  backfill = false
): void {
  const current = record.pipelineRun
  const old = previous?.pipelineRun
  if (!historyProject(record) || (!current && !old)) {
    return
  }
  const state: HistoryState = structuredClone(
    previous?.pipelineHistory ?? {
      sequence: 0,
      pending: [],
      partial: backfill || !!old,
      overflow: false
    }
  )
  const revision = state.sequence + 1
  const runs: HistoryRun[] = []
  if (old && old.id !== current?.id && previous) {
    runs.push(
      project(
        previous,
        old,
        previous.pipelineHistory ? previous : undefined,
        record.updatedAt,
        revision,
        state.partial
      )
    )
    state.partial = false
    delete state.definition
  }
  if (current) {
    const next = project(
      record,
      current,
      previous?.pipelineHistory ? previous : undefined,
      null,
      revision,
      state.partial
    )
    state.definition = next.definition
    if (
      next.stages.length ||
      old?.id !== current.id ||
      old.status !== current.status ||
      previous?.archivedAt !== record.archivedAt ||
      state.overflow ||
      !previous?.pipelineHistory
    ) {
      runs.push(next)
    }
  }
  if (!runs.length) {
    return
  }
  const terminal =
    !!record.archivedAt ||
    old?.id !== current?.id ||
    current?.status !== 'running' ||
    runs.some((r) => r.stages.some((s) => s.finishedAt))
  if (state.pending.length >= MAX_HISTORY_PENDING - (terminal ? 0 : 4)) {
    state.partial = true
    state.overflow = true
  } else {
    state.sequence = revision
    state.overflow = false
    state.pending.push({ sequence: revision, runs })
  }
  record.pipelineHistory = state
}
