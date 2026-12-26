import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { changeImpact } from './change-impact'
import { changeOwners } from './change-owners'
import { checkCorrection } from './check-correction'
import { checkPlan } from './check-plan'
import { delegation } from './delegation'
import { editVersions } from './edit-versions'
import { languageTools } from './language-tools'
import { pinnedContext } from './pinned-context'
import { present } from './present'
import { projectKnowledge } from './project-knowledge'
import { runSummary } from './run-summary'
import { shorterOutput } from './shorter-output'
import { toolSelection } from './tool-selection'
import { trajectory } from './trajectory'
import { trajectoryHistory } from './trajectory-history'

export default harnessExtension([
  runSummary,
  checkPlan,
  checkCorrection,
  // Before pinned context, which reports what each request holds.
  shorterOutput,
  pinnedContext,
  // After those two, so it sees each request as they leave it.
  trajectory,
  trajectoryHistory,
  toolSelection,
  present,
  languageTools,
  editVersions,
  changeImpact,
  delegation,
  changeOwners,
  projectKnowledge
])
