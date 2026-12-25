// The capabilities that gate an answerable `quirky view`. Each is advertised only once served, so a
// host can publish decisions before it can take an answer.

// Why: older hosts refuse a spec with `interaction` whole, and their strict params refuse
// `expectedVersion`. A host advertising this takes both, and replays a repeated operation id
// instead of writing twice.
export const AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY =
  'agent-session.interactive-views.v1' as const
// Why: apart from publishing, so a producer on a host that shows a decision but cannot admit an
// answer knows to ask in text too.
export const AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY =
  'agent-session.view-replies.v1' as const

// Why: client-declared, never a host capability. A client that does not draw the controls itself is
// sent the decision as a read-only summary (`readOnlyViewSummary`).
export const AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY =
  'agent-session.view-controls.v1' as const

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
