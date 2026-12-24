import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const BRANCH_COMMAND = 'probe-branch'

const FILE_TOOLS = ['edit', 'write']

async function readBytes(file) {
  try {
    return (await readFile(file)).toString('base64')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/**
 * Adds the local checks' behavior to the test extension. `probe` is `{ readConfig(), log(entry) }`.
 * Both hook sets always load, so each hook acts only when its own config key is set.
 */
export function registerLocalHooks(pi, probe) {
  function fail(hook) {
    probe.log({ type: 'threw', hook })
    throw new Error(`the probe broke ${hook}`)
  }

  pi.on('tool_call', async (event, ctx) => {
    if (!FILE_TOOLS.includes(event.toolName)) {
      return undefined
    }
    const { saveBeforeEdit, blockEdits, breakHooks } = probe.readConfig()
    const { toolCallId } = event
    if (saveBeforeEdit) {
      // a late read exposes a pi-bolt that does not wait for this hook
      await delay(10)
      const bytes = await readBytes(path.resolve(ctx.cwd, event.input.path))
      probe.log({ type: 'saved', toolCallId, bytes })
    }
    if (breakHooks) {
      fail('tool_call')
    }
    if (blockEdits) {
      probe.log({ type: 'blocked', toolCallId })
      return { block: true, reason: blockEdits }
    }
    return undefined
  })

  pi.on('tool_result', async (event, ctx) => {
    const { saveBeforeEdit, trimOutput } = probe.readConfig()
    if (saveBeforeEdit && FILE_TOOLS.includes(event.toolName)) {
      // a late read exposes a pi-bolt that starts the next edit without waiting for this hook
      await delay(10)
      const bytes = await readBytes(path.resolve(ctx.cwd, event.input.path))
      probe.log({ type: 'saved-after', toolCallId: event.toolCallId, bytes })
    }
    if (!trimOutput) {
      return undefined
    }
    probe.log({ type: 'trimmed', original: event.content.map((block) => block.text).join('') })
    return { content: [{ type: 'text', text: trimOutput }] }
  })

  pi.on('before_provider_request', (event) => {
    const { addToRequest, breakHooks } = probe.readConfig()
    if (breakHooks) {
      fail('before_provider_request')
    }
    if (!addToRequest) {
      return undefined
    }
    // setting anthropic-beta in before_provider_headers would replace pi's own betas
    const betas = [...(event.payload.betas ?? []), addToRequest.beta]
    probe.log({ type: 'set-betas', betas })
    return { ...event.payload, ...addToRequest.body, betas }
  })

  pi.registerCommand(BRANCH_COMMAND, {
    description: 'Return the chat to an earlier entry',
    handler: async (entryId, ctx) => {
      if (!probe.readConfig().branchCommand) {
        return
      }
      await ctx.waitForIdle()
      await ctx.navigateTree(entryId.trim())
    }
  })
}
