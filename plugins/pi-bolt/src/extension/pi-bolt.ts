import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { present } from './present'
import { runSummary } from './run-summary'

export default harnessExtension([runSummary, present])
