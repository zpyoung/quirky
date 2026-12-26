import { translate } from '@/i18n/i18n'
import type { RubricSetupProblem } from '../../../../shared/fork-loops/loop-rubric-setup'

export function rubricSetupProblemText(problem: RubricSetupProblem): string {
  switch (problem) {
    case 'assessor-agent':
      return translate(
        'fork.loops.adaptive.rubric.problem.assessorAgent',
        'No judge that runs without tools is selected for this rubric. Choose Claude as its assessor, or remove the rubric.'
      )
    case 'cost-cap-unmetered':
      return translate(
        'fork.loops.adaptive.rubric.problem.costCapUnmetered',
        "This host can't count a rubric's own cost against the loop's cost cap."
      )
    case 'folder-diff':
      return translate(
        'fork.loops.adaptive.rubric.problem.folderDiff',
        'A folder workspace has no diff for a rubric to read.'
      )
    case 'folder-protected-paths':
      return translate(
        'fork.loops.adaptive.rubric.problem.folderProtectedPaths',
        "A rubric can't be used with protected paths in a folder workspace, where they can't be checked."
      )
    case 'pairwise-needs-snapshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.pairwiseNeedsSnapshots',
        'Two versions can only be compared for an Improve goal in a Git workspace, which keeps the earlier ones.'
      )
    case 'screenshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.screenshots',
        "This host's assessor can't read screenshots yet."
      )
    case 'too-many-screenshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.tooManyScreenshots',
        'A rubric can use at most 4 screenshots.'
      )
  }
}
