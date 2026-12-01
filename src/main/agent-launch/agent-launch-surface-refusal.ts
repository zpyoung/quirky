import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '../../shared/agent-launch-surface'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

/** An explicit chat the host cannot run. Before launch effects a launch that throws it had none, so
 *  its replay answers with the same words; once a workspace was created for it, that workspace stays
 *  and only the agent is refused. */
export class AgentLaunchSurfaceUnavailableError extends OrchestrationError {
  readonly workspaceCreated: boolean

  constructor(message: string, options?: { workspaceCreated?: boolean }) {
    super(AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE, message)
    this.workspaceCreated = options?.workspaceCreated === true
  }
}
