import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { pinnedContext } from './pinned-context'
import { runSummary } from './run-summary'
import { trajectory } from './trajectory'

export default harnessExtension([runSummary, trajectory, pinnedContext])
