export const ANTIGRAVITY_HOOK_BUNDLE_NAME = 'quirky-status'

export const ANTIGRAVITY_EVENTS = [
  { eventName: 'PreInvocation', schema: 'direct' },
  { eventName: 'PostInvocation', schema: 'direct' },
  { eventName: 'Stop', schema: 'direct' },
  // PreToolUse is the only pre-tool signal Antigravity emits; without it panes show a bare "Working" spinner (#12898).
  { eventName: 'PreToolUse', schema: 'tool' },
  { eventName: 'PostToolUse', schema: 'tool' }
] as const

// Why: Antigravity requires a decision on PreToolUse and reads silence as deny (#2426). Of the documented values
// only "ask" defers to the user's permission config — "allow" would auto-approve every tool call Quirky observes.
export const ANTIGRAVITY_PRE_TOOL_USE_DECISION = '{"decision":"ask"}'

export type AntigravityEvent = (typeof ANTIGRAVITY_EVENTS)[number]
