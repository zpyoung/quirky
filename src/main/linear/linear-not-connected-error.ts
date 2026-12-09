import { linearError, type LinearAgentAccessError } from './issue-context-errors'

// Each Quirky host keeps its own Linear key, and a headless host has no Settings window to connect from.
export function linearNotConnectedError(retryAction?: string): LinearAgentAccessError {
  const retry = retryAction ? `, then retry the ${retryAction}` : ''
  return linearError('linear_not_connected', 'Linear is not connected on this Quirky host.', {
    nextSteps: [
      `Connect Linear on this Quirky host (in its Settings, or with \`quirky linear connect\` aimed at this host)${retry}.`
    ]
  })
}
