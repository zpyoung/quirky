import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { runSummary } from './run-summary'
import { toolSelection } from './tool-selection'

export default harnessExtension([runSummary, toolSelection])
