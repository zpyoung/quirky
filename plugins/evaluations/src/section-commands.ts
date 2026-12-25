import type { Context } from '@quirky/plugin-sdk'
import type { WithProjectDb } from './dataset/dataset-commands'
import { changeExperiments, readExperiments } from './experiments/experiment-commands'
import { experimentSteps } from './experiments/experiment-steps'
import { changeFrontiers, readFrontiers } from './search/frontier-commands'
import { changeWorkEvidence, readWorkEvidence } from './work-evidence/work-evidence-commands'
import { workImportStep } from './work-evidence/work-import'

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

/** Each needs a command and a panel command of the same ID in the manifest. */
export const SECTION_COMMANDS: Readonly<Record<string, SectionCommand>> = {
  'experiments.read': readExperiments,
  'experiments.act': changeExperiments,
  'frontiers.read': readFrontiers,
  'frontiers.act': changeFrontiers,
  'workEvidence.read': readWorkEvidence,
  'workEvidence.act': changeWorkEvidence
}

/** The first one also needs the command `work.tick` and the job `evaluations.work` in the manifest. */
export const BACKGROUND_STEPS: readonly BackgroundStep[] = [workImportStep, experimentSteps]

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
