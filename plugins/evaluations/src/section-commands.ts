import type { Context } from '@quirky/plugin-sdk'
import type { WithProjectDb } from './dataset/dataset-commands'
import { changeExperiments, readExperiments } from './experiments/experiment-commands'
import { experimentSteps } from './experiments/experiment-steps'
import { changeLoops, readLoops } from './loops/loop-commands'
import { deleteLoops } from './loops/loop-store'
import { loopSteps } from './loops/loop-sync'
import { deleteAnalyses } from './proposals/analysis-deletion'
import { changeFrontiers, readFrontiers } from './search/frontier-commands'
import type { EvaluationsDb } from './store/evaluations-db'

/** Checks its own input and gives reasons through `answer`. */
export type SectionCommand = (
  context: Context,
  input: unknown,
  withProjectDb: WithProjectDb
) => Promise<object>

/** One pass over the projects. It saves its place, so the next pass can go on after a crash. */
export type BackgroundStep = {
  run(
    context: Context,
    projects: readonly string[],
    withProjectDb: WithProjectDb,
    deadline: number
  ): Promise<void>
  /** Forgets what an earlier worker still had running. */
  reset(): void
}

export type WorkerSection = {
  /** Each needs a command of the same ID in the manifest, and a panel command if the panel calls it. */
  commands?: Readonly<Record<string, SectionCommand>>
  /** Runs in the job `evaluations.work`. */
  step?: BackgroundStep
  /** Deletes what the section made from stored runs. It joins the transaction that deletes them. */
  deleteMadeFromRuns?(store: EvaluationsDb, projectKey: string): void
}

const WORKER_SECTIONS: readonly WorkerSection[] = [
  {
    commands: { 'loops.read': readLoops, 'loops.act': changeLoops },
    step: loopSteps,
    deleteMadeFromRuns: deleteLoops
  },
  {
    commands: { 'experiments.read': readExperiments, 'experiments.act': changeExperiments },
    step: experimentSteps
  },
  // Place for searches: `searches.read`, `searches.act` and their step.
  { commands: { 'frontiers.read': readFrontiers, 'frontiers.act': changeFrontiers } },
  // Place for proposals: `proposals.read`, `proposals.act`, the tools for agents and their step.
  { deleteMadeFromRuns: deleteAnalyses }
]

export const SECTION_COMMANDS = WORKER_SECTIONS.flatMap(({ commands = {} }) =>
  Object.entries(commands)
)

export const BACKGROUND_STEPS = WORKER_SECTIONS.flatMap(({ step }) => step ?? [])

export function deleteMadeFromRuns(store: EvaluationsDb, projectKey: string): void {
  for (const section of WORKER_SECTIONS) {
    section.deleteMadeFromRuns?.(store, projectKey)
  }
}

/** A step that fails is logged and the next ones still run, each with an equal share of the time. */
export async function runBackgroundSteps(
  steps: readonly BackgroundStep[],
  run: (step: BackgroundStep, deadline: number) => Promise<void>,
  deadline: number,
  checkFence: () => void
): Promise<void> {
  for (const [index, step] of steps.entries()) {
    const now = Date.now()
    if (now >= deadline) {
      return
    }
    try {
      await run(step, now + (deadline - now) / (steps.length - index))
    } catch (error) {
      checkFence()
      console.error('Could not finish a background step', error)
    }
  }
}
