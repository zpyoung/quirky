import type { SetupRunPolicy } from '../../shared/quirky-yaml-hook-types'
import type { LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import {
  raceRefusalText,
  raceStartRefusal,
  type RaceRefusal
} from '../../shared/fork-loops/loop-race-eligibility'
import type { LoopRevisions } from '../../shared/fork-loops/loop-owner-decision'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCheckpointStore } from './loop-checkpoint-store'
import { gitWorkspaceRoot } from './loop-checkpoint-tree'
import type { LoopCheckpoints } from './loop-checkpoints'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopHandoffSources, LoopTargets } from './loop-driver-types'
import { measurementEnvironment } from './loop-measurement-environment'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { readOutputs } from './loop-output-files'
import { claimQueueItem } from './loop-queue-claim'
import { raceInputsOf, raceInputsRefusal } from './loop-race-inputs'
import { raceScope, type RaceStart, type StoredRace } from './loop-race-records'
import type { RaceSessions } from './loop-race-sessions'
import type { LoopRaceStore } from './loop-race-store'
import { raceContents, repositoriesIn, treeWithoutQuirkyFiles } from './loop-race-tree'
import type { LoopStore } from './loop-store'
import { workspaceInput } from './loop-workspace-input'

/** Filed when branches moved during a race, which is no change the loop is known to have made. */
export const RACE_BRANCH_EFFECT = 'Branches changed while the race ran: '

export type RaceStartDeps = Pick<LoopHandoffSources, 'readResource'> & {
  loops: LoopStore
  store: LoopRaceStore
  ledger: Pick<LoopBudgetLedger, 'raceRefusal'>
  checkpoints: Pick<LoopCheckpoints, 'recordRaceFiles'>
  checkpointStore: Pick<LoopCheckpointStore, 'listEffects'>
  sessions: Pick<RaceSessions, 'refusal'>
  tools: Pick<LoopEvidenceTools, 'snapshotTree'>
  targets(worktreeId: string): Promise<LoopTargets>
  setupPolicy(worktreeId: string): SetupRunPolicy | null
}

export type RaceRequest = {
  raceId: string
  purpose: StoredRace['purpose']
  trigger: StoredRace['trigger']
  /** The race whose start and shares this one repeats. */
  compareWith: string | null
  /** What the person saw when they asked; null for the host's own races. */
  seen: LoopRevisions | null
}

/** A race that can't go on, with the reason a person reads. */
export class RaceRefusedError extends LoopStoreError {
  constructor(readonly refusal: RaceRefusal) {
    super('loop_invalid_transition', raceRefusalText(refusal))
    this.name = 'RaceRefusedError'
  }
}

async function workspaceFacts(
  workspace: LoopWorkspaceTarget,
  tools: Pick<LoopEvidenceTools, 'snapshotTree'>
) {
  const { kind, runGit, workspacePath } = workspace
  if (kind === 'folder' || !runGit) {
    return { workspace: 'folder' as const, hasCommit: false, submodules: [] }
  }
  const isRoot = (await gitWorkspaceRoot(workspacePath)) !== null
  const hasCommit = await runGit(['rev-parse', '--verify', '-q', 'HEAD']).then(
    () => true,
    () => false
  )
  // also one that git doesn't track yet, which only a snapshot shows
  const snapshot = isRoot && hasCommit ? await tools.snapshotTree(workspace) : null
  return {
    workspace: isRoot ? ('git-root' as const) : ('git-subfolder' as const),
    hasCommit,
    submodules: snapshot ? await repositoriesIn(workspacePath, snapshot.treeId) : []
  }
}

async function unavailableAgents(
  sessions: Pick<RaceSessions, 'refusal'>,
  loop: StoredLoop,
  { approaches }: LoopRaceConfig
): Promise<{ agent: string; reason: string }[]> {
  const answers = await Promise.all(
    approaches.map(async (approach) => ({
      agent: TUI_AGENT_DISPLAY_NAMES[approach.agent],
      reason: await sessions.refusal(loop, approach)
    }))
  )
  return answers.flatMap(({ agent, reason }) => (reason === null ? [] : [{ agent, reason }]))
}

/** The first reason a race can't start. It creates and holds nothing. */
export async function raceRefusalFor(
  deps: RaceStartDeps,
  loop: StoredLoop,
  config: LoopRaceConfig | undefined,
  request: RaceRequest
): Promise<RaceRefusal | null> {
  const { workspace, check } = await deps.targets(loop.worktreeId)
  const facts = await workspaceFacts(workspace, deps.tools)
  const first = request.compareWith === null ? null : deps.store.get(request.compareWith)
  const firstStart = first?.loopId === loop.id && first.report ? first.start : null
  const inputs = raceInputsOf(loop.config.handoff)
  return raceStartRefusal({
    config: { ...loop.config, race: config },
    loopState: loop.state,
    isCurrentRevision:
      request.seen === null ||
      (request.seen.action === loop.revisions.action &&
        request.seen.config === loop.revisions.config),
    hasOpenRace: deps.store.openRace(loop.id) !== null,
    comparison:
      request.compareWith === null
        ? null
        : {
            matchesFirstRace:
              firstStart !== null &&
              firstStart.objective.revision === loop.objective?.revision &&
              firstStart.environment === measurementEnvironment(check) &&
              structuralValuesEqual(firstStart.inputs, inputs),
            hasOtherWaves: first?.config.waves !== config?.waves,
            applies: request.purpose !== 'compare'
          },
    host: check.type === 'local' ? 'local' : 'remote',
    ...facts,
    setupPolicy: facts.workspace === 'folder' ? null : deps.setupPolicy(loop.worktreeId),
    unsavedReason: null,
    effects: deps.checkpointStore
      .listEffects(loop.id)
      .filter(({ description }) => !description.startsWith(RACE_BRANCH_EFFECT)),
    copy: await raceInputsRefusal(deps, loop, firstStart ?? { inputs, copies: null }),
    unavailableAgents: config ? await unavailableAgents(deps.sessions, loop, config) : [],
    budget: config
      ? (deps.ledger.raceRefusal(loop, { raceId: request.raceId, race: config })?.refusal ?? null)
      : null
  })
}

/** What the loop would work on next, as its driver decided. */
export type RaceSource = 'repeat' | { queueItemId: string }

/**
 * Saves the loop's files as they are now, takes the queue item once for the whole race, and fixes
 * everything its workers and checks start from.
 */
export async function freezeRaceStart(
  deps: RaceStartDeps,
  loop: StoredLoop,
  race: StoredRace,
  source: RaceSource
): Promise<StoredRace> {
  const { objective } = loop
  const { adaptive, promptSource } = loop.config
  const first = race.compareWith === null ? null : deps.store.get(race.compareWith)
  const named = first?.start ?? { inputs: raceInputsOf(loop.config.handoff), copies: null }
  // a request can wait long for the loop's next step
  const refusal = await raceInputsRefusal(deps, loop, named)
  if (refusal) {
    throw new RaceRefusedError(refusal)
  }
  if (first?.start) {
    return deps.store.move(race, 'calibrating', { start: { ...first.start, setup: null } })
  }
  if (!adaptive || !objective) {
    throw new RaceRefusedError({ code: 'standard-loop', detail: null })
  }
  const { workspace, check } = await deps.targets(loop.worktreeId)
  const root = workspace.workspacePath
  const roots = loop.config.checkpoints?.outputs ?? []
  const snapshot = await deps.tools.snapshotTree(workspace)
  const outputs = roots.length > 0 ? await readOutputs(root, roots) : null
  const head = snapshot?.headSha
  if (!snapshot || !head) {
    throw new RaceRefusedError({ code: 'start-not-saved', detail: 'git could not read them' })
  }
  const repositories = await repositoriesIn(root, snapshot.treeId)
  if (repositories.length > 0) {
    throw new RaceRefusedError({ code: 'submodules', detail: repositories.join(', ') })
  }
  const saved = await deps.checkpoints.recordRaceFiles(loop, {
    scope: raceScope(race.id),
    workspace,
    input: workspaceInput({ tree: snapshot.treeId }, outputs),
    parentSeq: null
  })
  if (saved.unsavedReason !== null) {
    throw new RaceRefusedError({ code: 'start-not-saved', detail: saved.unsavedReason })
  }
  const tree = await treeWithoutQuirkyFiles(root, snapshot.treeId)
  return deps.store.atomically(() => {
    let item = claimQueueItem(deps.loops, loop.id, source, true)
    if (promptSource.kind === 'queue' && !item) {
      // the item was removed since the loop decided to work on it
      const next = deps.loops.listQueue(loop.id).find(({ state }) => state === 'pending')
      item = next ? claimQueueItem(deps.loops, loop.id, { queueItemId: next.id }, true) : null
      if (!item) {
        return deps.store.move(race, 'failed', { reason: RACE_REASONS['loop-finished'] })
      }
    }
    const start: RaceStart = {
      checkpoint: saved.seq,
      contents: raceContents(tree, outputs),
      head,
      objective,
      adaptive,
      environment: measurementEnvironment(check),
      protectedPaths: loop.config.protectedPaths ?? [],
      prompt: item?.body ?? (promptSource.kind === 'repeat' ? promptSource.body : ''),
      inputs: named.inputs,
      copies: null,
      queueItemId: item?.id ?? null,
      setup: null
    }
    return deps.store.move(race, 'calibrating', { start })
  })
}
