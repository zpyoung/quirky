import type { MercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import type { BotAssignmentRow } from './bot-assignment-store'

/** Mercury's own bounded delegation tool: at most 6 tasks a call, and children cannot delegate. */
export const MERCURY_DELEGATION_TOOL = 'delegate_task'

/**
 * The Mercury policy a session carrying `assignment` runs under. Native research adds only
 * Mercury's delegation tool, and only when the assignment permits research; every other tool and
 * restriction is the base grant's, so delegated children inherit them and nothing widens. Any
 * other assignment runs under the base grant unchanged.
 */
export function assignmentPolicyGrant(
  base: MercuryPolicyGrant,
  assignment: Pick<BotAssignmentRow, 'assignmentId' | 'executor' | 'permittedActions' | 'state'>
): MercuryPolicyGrant {
  const delegates =
    assignment.state === 'open' &&
    assignment.executor.kind === 'native' &&
    assignment.permittedActions.includes('research')
  const tools = base.tools.filter(
    (tool) => !(tool.source === 'delegation' && tool.name === MERCURY_DELEGATION_TOOL)
  )
  if (!delegates) {
    return { ...base, tools }
  }
  return {
    ...base,
    policyId: `${base.policyId}:research`,
    tools: [...tools, { name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }]
  }
}
