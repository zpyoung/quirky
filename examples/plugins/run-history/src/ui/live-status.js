const FALLBACKS = {
  not_provided: 'Live updates need a newer Pipelines plugin. Refresh to see changes.',
  too_many_subscriptions: 'Too many runs are open live. Refresh to see changes.'
}
const GONE = { revoked: 'You no longer have access to this project.' }

function fallbackText(reason) {
  return reason.startsWith('unsupported')
    ? FALLBACKS.not_provided
    : (FALLBACKS[reason] ?? 'Live updates are unavailable. Refresh to see changes.')
}

/** One line for screen readers and everyone else. It changes only when the condition does. */
export function liveText({ phase, reason, run }) {
  switch (phase) {
    case 'loading':
      return 'Loading run…'
    case 'reconnecting':
      return run ? 'Reconnecting… This may be out of date.' : 'Reconnecting…'
    case 'live':
      return run.archivedAt ? 'Archived · late costs still appear here' : 'Live'
    case 'stale':
      return reason === 'usage_late'
        ? 'Costs are late. Everything else is live.'
        : 'Pipelines isn’t answering. This may be out of date.'
    case 'fallback':
      return fallbackText(reason)
    default:
      return GONE[reason] ?? 'This run no longer exists.'
  }
}

export function revisionText({ run, checkedAt }) {
  return run ? `Revision ${run.revision} · Checked ${new Date(checkedAt).toLocaleTimeString()}` : ''
}
