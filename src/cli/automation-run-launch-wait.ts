import type { AutomationOwnerPrecondition } from '../shared/automation-owner-precondition'
import type { AutomationRun } from '../shared/automations-types'
import type { RuntimeClient } from './runtime-client'

/** How long `automations run` waits for its run to leave the queue before printing it anyway. */
export const AUTOMATION_RUN_LAUNCH_WAIT_MS = 10_000
const LAUNCH_POLL_MS = 500

/** Where a manual run ends when its launch was refused or failed. */
export const AUTOMATION_RUN_LAUNCH_REFUSED: ReadonlySet<AutomationRun['status']> = new Set([
  'dispatch_failed',
  'skipped_unavailable',
  'skipped_needs_interactive_auth',
  'skipped_precheck',
  'skipped_missed'
])

/** Run now answers with the queued row; follow it until it leaves the queue or the wait ends.
 *  An older host without the one-row read leaves the row as queued. */
export async function awaitAutomationRunLaunch(
  client: Pick<RuntimeClient, 'call'>,
  run: AutomationRun,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  options: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<AutomationRun> {
  const waitMs = options.waitMs ?? AUTOMATION_RUN_LAUNCH_WAIT_MS
  const pollMs = options.pollMs ?? LAUNCH_POLL_MS
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let current = run
  for (let waited = 0; current.status === 'pending' && waited < waitMs; waited += pollMs) {
    await sleep(pollMs)
    const reply = await client.call<{ run?: AutomationRun | null }>('automation.runs', {
      automationId: run.automationId,
      runId: run.id,
      ...(expectedOwner ? { expectedOwner } : {})
    })
    const read = reply.result.run
    if (!read || read.id !== run.id) {
      return current
    }
    current = read
  }
  return current
}
