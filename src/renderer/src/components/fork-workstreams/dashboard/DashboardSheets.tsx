import { selectWorkstreamMemberSessions } from '@/fork-workstreams/workstream-selectors'
import { useAppStore } from '@/store'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { DecisionDetailSheet } from '../DecisionDetailSheet'
import { StandingRulesSheet } from '../StandingRulesSheet'
import { workerLabelsForDecision } from './decision-worker-labels'

/** The decision detail and standing rules sheets, which any dashboard tab can open. */
export function DashboardSheets({
  workstream
}: {
  workstream: Workstream
}): React.JSX.Element | null {
  const { id } = workstream
  const sheet = useAppStore((state) => state.workstreamDashboardSheet ?? null)
  const closeSheet = useAppStore((state) => state.closeWorkstreamDashboardSheet)
  const sessions = useAppStore((state) => selectWorkstreamMemberSessions(state, id))
  if (sheet?.workstreamId !== id) {
    return null
  }
  if (sheet.kind === 'decision') {
    return (
      <DecisionDetailSheet
        workstreamId={id}
        decisionId={sheet.decisionId}
        workerLabels={workerLabelsForDecision(
          sessions,
          (workstream.decisions ?? []).find((decision) => decision.id === sheet.decisionId)
        )}
        onClose={closeSheet}
      />
    )
  }
  return <StandingRulesSheet workstreamId={id} onClose={closeSheet} />
}
