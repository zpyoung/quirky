import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { pinnedContext } from './pinned-context'
import { runSummary } from './run-summary'

export default harnessExtension([runSummary, pinnedContext])
