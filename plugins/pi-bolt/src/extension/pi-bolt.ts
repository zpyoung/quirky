import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { checkCorrection } from './check-correction'
import { checkPlan } from './check-plan'
import { pinnedContext } from './pinned-context'
import { present } from './present'
import { projectKnowledge } from './project-knowledge'
import { runSummary } from './run-summary'
import { shorterOutput } from './shorter-output'
import { toolSelection } from './tool-selection'
import { trajectory } from './trajectory'

export default harnessExtension([
  runSummary,
  checkPlan,
  checkCorrection,
  trajectory,
  // Before pinned context, which reports what each request holds.
  shorterOutput,
  pinnedContext,
  toolSelection,
  present,
  projectKnowledge
])
