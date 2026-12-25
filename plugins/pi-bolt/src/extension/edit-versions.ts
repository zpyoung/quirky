import { defineHarnessModule } from '@quirky/plugin-sdk/harness-bridge'
import { member, text } from './pi-event-values'

/** Pi waits no longer than three seconds, and a later copy could be of the edited file. */
const WAIT_MS = 2_500

/** Holds Pi's own edits for a moment on each side, so that Quirky can save what the file held.
 *  Quirky reads and judges by itself, and an edit runs whether or not it could. */
export const editVersions = defineHarnessModule({
  id: 'edit-versions',
  start(bridge) {
    /** Whether Pi still waited when Quirky had read the file, by tool call. */
    const held = new Map<string, boolean>()
    const ask = async (request: Promise<unknown>): Promise<boolean> => {
      try {
        await request
        return true
      } catch {
        return false
      }
    }

    bridge.onTurnedOff(() => held.clear())
    bridge.on('tool_call', async ({ toolCallId: callId, toolName: tool, input }) => {
      const path = text(member(input, 'path'))
      if ((tool !== 'edit' && tool !== 'write') || !path) {
        return
      }
      held.set(callId, false)
      const options = { timeoutMs: WAIT_MS }
      held.set(callId, await ask(bridge.request('before', { callId, tool, path }, options)))
    })
    bridge.on('tool_result', async ({ toolCallId: callId }) => {
      const wasHeld = held.get(callId)
      held.delete(callId)
      if (wasHeld !== undefined) {
        await ask(bridge.request('after', { callId, held: wasHeld }, { timeoutMs: WAIT_MS }))
      }
    })
    // A call Pi refused or stopped has no result.
    bridge.on('tool_execution_end', ({ toolCallId }) => {
      held.delete(toolCallId)
    })
  }
})
