import type { ScopeEvent } from '../contracts/scope-v1'

const SCOPE_EVENT_TEXT_MAX = 4096
const SCOPE_EVENT_OPTION_ID_MAX = 128

// a split surrogate pair would not survive the host's JSON boundary.
function clip(text: string): string {
  return text.length > SCOPE_EVENT_TEXT_MAX
    ? text.slice(0, SCOPE_EVENT_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, '')
    : text
}

/**
 * One over-long field would fail the strict v1 page and hold back every event in the project.
 * Clipped on read, so rows an earlier release stored are covered; the decision keeps its full text.
 */
export function clipScopeEventText(event: ScopeEvent): ScopeEvent {
  if (event.kind === 'scope.decision.settled') {
    const { optionId, text } = event
    return {
      ...event,
      // a shortened id could name another option, and one this long names none.
      optionId: optionId && optionId.length > SCOPE_EVENT_OPTION_ID_MAX ? null : optionId,
      text: text === null ? null : clip(text)
    }
  }
  if (event.kind === 'scope.worker.ended' && event.summary !== null) {
    return { ...event, summary: clip(event.summary) }
  }
  return event
}
