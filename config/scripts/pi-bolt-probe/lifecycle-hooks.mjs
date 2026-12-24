/** A name no build has, so subscribing to it shows how pi-bolt treats a hook it lacks. */
export const ABSENT_HOOK = 'quirky_probe_absent_hook'

// tool_call is left out, because an error there blocks the call on purpose
const OPTIONAL_HOOKS = [
  'session_start',
  'before_agent_start',
  'agent_start',
  'context',
  'turn_end',
  'tool_execution_start',
  'tool_result',
  'tool_execution_end',
  'agent_end',
  'agent_before_settle',
  'agent_settled'
]

const customMessage = (content) => ({
  type: 'custom_message',
  customType: 'quirky-probe',
  content,
  display: false
})

/** What each hook reports about itself: identities and flags only, never message text. */
const FACTS = {
  session_start: ({ reason }) => ({ reason }),
  before_agent_start: ({ messageType }) => ({ messageType }),
  tool_execution_start: ({ toolCallId, toolName }) => ({ toolCallId, toolName }),
  tool_call: ({ toolCallId, toolName }) => ({ toolCallId, toolName }),
  tool_result: ({ toolCallId, toolName, isError }) => ({ toolCallId, toolName, isError }),
  tool_execution_end: ({ toolCallId, toolName, isError }) => ({ toolCallId, toolName, isError }),
  agent_settled: ({ aborted }) => ({ aborted }),
  session_compact: ({ fromExtension }) => ({ fromExtension })
}

/**
 * Adds the lifecycle checks' behavior to the test extension. `probe` is
 * `{ readConfig(), log(entry) }`. Each hook acts only when its own config key is set.
 */
export function registerLifecycleHooks(pi, probe) {
  let continued = false

  const answers = {
    before_agent_start: (event, { startContext }) =>
      startContext && {
        message: { customType: 'quirky-probe', content: startContext.message, display: false },
        systemPrompt: `${event.systemPrompt}\n\n${startContext.systemPrompt}`
      },
    tool_call: ({ toolCallId }, { blockCalls }) =>
      blockCalls?.ids.includes(toolCallId) ? { block: true, reason: blockCalls.reason } : undefined,
    agent_before_settle: (event, { continueOnce }) => {
      if (!continueOnce || continued) {
        return undefined
      }
      continued = true
      return { entries: [...event.entries, customMessage(continueOnce)], continue: true }
    }
  }

  for (const name of [...OPTIONAL_HOOKS, 'tool_call', 'session_compact']) {
    pi.on(name, (event) => {
      const config = probe.readConfig()
      if (config.failHooks && OPTIONAL_HOOKS.includes(name)) {
        probe.log({ type: 'hook', name, threw: true })
        throw new Error(`the probe broke ${name}`)
      }
      if (config.observeHooks) {
        probe.log({ type: 'hook', name, ...FACTS[name]?.(event) })
      }
      return answers[name]?.(event, config) || undefined
    })
  }

  if (probe.readConfig().subscribeToAbsentHook) {
    pi.on(ABSENT_HOOK, () => probe.log({ type: 'hook', name: ABSENT_HOOK }))
  }
}
