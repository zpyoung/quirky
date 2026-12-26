import { LOOP_EVIDENCE_SCOPE } from '../../shared/fork-loops/adaptive-evidence-groups'
import { tradeoffMetrics } from '../../shared/fork-loops/adaptive-objective'
import {
  isContender,
  type LoopAttempt,
  type LoopComparedResult,
  type LoopResultComparison,
  type LoopResultQuestion
} from '../../shared/fork-loops/loop-checkpoint'
import { checkpointRoles } from '../../shared/fork-loops/loop-checkpoint-judgement'
import {
  compareLoopResults,
  resultQuestionOf,
  type ResultCheckpoint
} from '../../shared/fork-loops/loop-result-comparison'
import {
  isBeatenResult,
  resultProgress,
  standsFor
} from '../../shared/fork-loops/loop-result-progress'
import type { ProgressVerdict } from '../../shared/fork-loops/adaptive-observation'
import { filesReplacedAt } from './loop-applied-restores'
import type { LoopCheckpointChoiceStore } from './loop-checkpoint-choice-store'
import type { LoopCheckpointStore, StoredCheckpoint } from './loop-checkpoint-store'
import type { StoredLoop } from './loop-database'
import { parseWorkspaceInput } from './loop-workspace-input'

/** Alternatives whose files are kept while nobody has chosen between them. */
const FRONTIER_CHECKPOINTS_KEPT = 50

type SavedFiles = ResultCheckpoint['files']

/** Names the files a restore could put back; in a folder those are only the named outputs. */
function contentsOf(loop: StoredLoop, { input }: StoredCheckpoint): string | null {
  const { tree, outputs } =
    input === null ? { tree: null, outputs: null } : parseWorkspaceInput(input)
  return loop.workspaceKind === 'folder' ? outputs : tree && JSON.stringify([tree, outputs])
}

/** What the stored row says about its files, without looking at the disk. */
function recordedFiles(row: StoredCheckpoint): SavedFiles {
  return row.releasedAt !== null ? 'released' : row.unsavedReason !== null ? 'incomplete' : 'kept'
}

/** How a loop with trade-offs got on, as its comparison reads the results. */
export type ComparedProgress = {
  after(iteration: LoopAttempt): ProgressVerdict
  isBeaten(checkpoint: number, by: number): boolean
}

/** Compares a loop's checkpoints on every number its goal names. It stores nothing. */
export class LoopComparedResults {
  /** `worktree ps` asks about every loop each time, and a comparison can take 100 ms. */
  private readonly questions = new Map<
    string,
    { revision: number; question: LoopResultQuestion | undefined }
  >()

  constructor(
    private readonly deps: {
      store: Pick<LoopCheckpointStore, 'list' | 'listRestores'>
      choices: Pick<LoopCheckpointChoiceStore, 'get'>
    }
  ) {}

  /** Null without trade-offs. `files` says what the disk holds, where that was checked. */
  compare(
    loop: StoredLoop,
    files: ReadonlyMap<number, SavedFiles> = new Map(),
    ranksLostFiles = false
  ): LoopResultComparison | null {
    const { adaptive } = loop.config
    if (!adaptive || !loop.objective || tradeoffMetrics(adaptive.objective).length === 0) {
      return null
    }
    const { revision } = loop.objective
    const rows = this.deps.store.list(loop.id).filter(({ scope }) => scope === LOOP_EVIDENCE_SCOPE)
    const peers = rows.filter(({ objectiveRevision }) => objectiveRevision === revision)
    const comparison = compareLoopResults({
      adaptive,
      objective: loop.objective,
      rows: rows.map((row) => ({
        ...row,
        contents: contentsOf(loop, row),
        files: files.get(row.seq) ?? recordedFiles(row)
      })),
      choice: this.deps.choices.get(loop.id),
      best: checkpointRoles(peers).best?.seq ?? null,
      ranksLostFiles
    })
    // a restore moved the files, and nothing has measured them since
    const isRestored = rows.at(-1)?.epoch !== loop.restoreEpoch
    return comparison && isRestored ? { ...comparison, current: null } : comparison
  }

  /** Null without trade-offs. Letting go of a result's files changes nothing about how it did. */
  progress(loop: StoredLoop): ComparedProgress | null {
    const rows = this.deps.store.list(loop.id)
    // retention holds on to the baseline and the best even when their files were never saved
    const held = new Map(
      rows.map(({ seq, releasedAt }) => [seq, releasedAt === null ? 'kept' : 'released'] as const)
    )
    const comparison = this.compare(loop, held, true)
    if (!comparison) {
      return null
    }
    const { results } = comparison
    const replacedAt = filesReplacedAt(this.deps.store, loop.id)
    return {
      after: ({ n, attempt }) => {
        const until = replacedAt({ n, attempt }) ?? Infinity
        const row = rows.findLast(
          ({ iteration, at }) => at <= until && iteration?.n === n && iteration.attempt === attempt
        )
        return row ? resultProgress(results, row.seq) : 'unknown'
      },
      isBeaten: (checkpoint, by) => isBeatenResult(results, checkpoint, by)
    }
  }

  /** The question a stopped loop leaves its owner; undefined while it runs or when none is open. */
  openQuestion(loop: StoredLoop): LoopResultQuestion | undefined {
    const mayAsk = loop.state === 'paused' || loop.state === 'completed' || loop.state === 'stopped'
    const revision = loop.objective?.revision
    if (
      !mayAsk ||
      revision === undefined ||
      tradeoffMetrics(loop.config.adaptive?.objective).length === 0
    ) {
      return undefined
    }
    const known = this.questions.get(loop.id)
    if (known?.revision === revision) {
      return known.question
    }
    const comparison = this.compare(loop)
    const question = comparison ? resultQuestionOf(comparison) : undefined
    this.questions.set(loop.id, { revision, question })
    return question
  }

  /** Call whenever a checkpoint or the choice changes. */
  forget(loopId: string): void {
    this.questions.delete(loopId)
  }

  /** The chosen checkpoint and the newest measurement of its files. */
  chosenCheckpoints(loop: StoredLoop, comparison = this.compare(loop)): Set<number> {
    const chosen = this.deps.choices.get(loop.id)?.checkpoint
    return new Set(
      chosen === undefined
        ? []
        : [chosen, ...(comparison?.results ?? []).filter(standsFor(chosen)).map(checkpointOf)]
    )
  }

  /** Every checkpoint the owner may still want: the choice, what it was picked from, the baseline. */
  wantedCheckpoints(loop: StoredLoop): Set<number> {
    const comparison = this.compare(loop)
    const wanted = this.chosenCheckpoints(loop, comparison)
    if (!comparison) {
      return wanted
    }
    const { baseline, selection, results } = comparison
    for (const seq of [
      ...(baseline === null ? [] : [baseline]),
      ...(selection.kind === 'selected' ? [selection.checkpoint] : []),
      ...results.filter(isContender).slice(-FRONTIER_CHECKPOINTS_KEPT).map(checkpointOf)
    ]) {
      wanted.add(seq)
    }
    return wanted
  }
}

const checkpointOf = ({ checkpoint }: LoopComparedResult): number => checkpoint
