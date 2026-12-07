import { parseExecutionHostId } from '../../../shared/execution-host'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/liaison-summary-capability'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { AppState } from '@/store/types'
import { selectWorkstreamHomeHostId, type WorkstreamOwnerState } from './workstream-selectors'

/**
 * Whether the host that owns the workstream advertises liaison summaries; this machine always does.
 * A host without the capability never writes versions or `lastOrchestratorReportAt`, so the summary
 * card stays out of its dashboard.
 */
export function selectWorkstreamLiaisonSummaryCapable(
  state: WorkstreamOwnerState & Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  workstream: Pick<Workstream, 'id' | 'home'>
): boolean {
  const host = parseExecutionHostId(selectWorkstreamHomeHostId(state, workstream))
  if (host?.kind === 'local') {
    return true
  }
  if (host?.kind !== 'runtime') {
    return false
  }
  return (
    state.runtimeStatusByEnvironmentId
      .get(host.environmentId)
      ?.status?.capabilities?.includes(WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY) === true
  )
}
