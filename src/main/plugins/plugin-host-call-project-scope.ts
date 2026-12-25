import { z } from 'zod'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { botAction, projectAlert } from '../../shared/plugins/plugin-workflows'
import { projectScope } from '../../shared/plugins/project-catalog'

// Only the project is read here, so the method's own parser reports every other fault.
const signalProject = z.object({ projectKey: projectScope })
const waitProject = z.object({ wait: signalProject })

/** A command invoked for some projects must not act on another through these host calls. */
export function refusesCallerProject(
  method: string,
  params: unknown,
  caller: PluginInvocation | undefined
): boolean {
  if (method === 'projectAlerts.send' || method === 'botItems.execute') {
    const schema = method === 'botItems.execute' ? botAction : projectAlert
    const job = schema.safeParse(params)
    return (
      !job.success ||
      caller?.kind !== 'job' ||
      caller.subject !== job.data.lease.jobId ||
      !caller.projectKeys.includes(job.data.projectKey)
    )
  }
  // An event handler has no caller; the job store still checks the plugin's grant.
  if (!caller) {
    return false
  }
  if (method === 'jobs.wait' || method === 'checks.wait') {
    const request = waitProject.safeParse(params)
    return request.success && !caller.projectKeys.includes(request.data.wait.projectKey)
  }
  if (method === 'jobs.signal' || method === 'checks.control' || method === 'checks.status') {
    const request = signalProject.safeParse(params)
    return request.success && !caller.projectKeys.includes(request.data.projectKey)
  }
  return false
}
