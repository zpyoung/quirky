import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { checkPlan } from './check-plan'
import { pinnedContext } from './pinned-context'
import { present } from './present'
import { projectKnowledge } from './project-knowledge'
import { runSummary } from './run-summary'
import { toolSelection } from './tool-selection'
import { trajectory } from './trajectory'

export default harnessExtension([
  runSummary,
  checkPlan,
  trajectory,
  pinnedContext,
  toolSelection,
  present,
  projectKnowledge
])
