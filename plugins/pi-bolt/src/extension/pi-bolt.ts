import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { checkPlan } from './check-plan'
import { runSummary } from './run-summary'

export default harnessExtension([runSummary, checkPlan])
