// The capabilities that gate an answerable `quirky view`. Neither is advertised until the host
// serves it, so today every peer negotiates `none` and every view stays passive.

// Why: older hosts refuse a spec with `interaction` whole. A host advertising this publishes one.
export const AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY =
  'agent-session.interactive-views.v1' as const
// Why: apart from publishing, so a producer on a host that shows a decision but cannot admit an
// answer knows to ask in text too.
export const AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY =
  'agent-session.view-replies.v1' as const

/** `none`: views are passive. `publish`: a decision can be shown but not answered. `reply`: both. */
export type ViewInteractionSupport = 'none' | 'publish' | 'reply'

/** Replies without publishing is `none`: there is nothing on that host to answer. */
export function viewInteractionSupport(
  capabilities: readonly string[] | undefined
): ViewInteractionSupport {
  if (!capabilities?.includes(AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY)) {
    return 'none'
  }
  return capabilities.includes(AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY) ? 'reply' : 'publish'
}
