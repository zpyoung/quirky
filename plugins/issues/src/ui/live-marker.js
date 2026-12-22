import { element, t } from './controls.js'

const checkStates = {
  success: ['✓', 'PR #{number} · checks passing'],
  failure: ['✕', 'PR #{number} · checks failing'],
  pending: ['…', 'PR #{number} · checks running']
}

/** Live work on an issue as a glyph and words, so it never depends on color. */
export function liveMarker(live) {
  if (live?.kind !== 'pr' && live?.kind !== 'agent') {
    return null
  }
  const [glyph, text] =
    live.kind === 'agent'
      ? ['●', t('{agent} working', { agent: live.agent })]
      : [
          checkStates[live.checks]?.[0] ?? '○',
          t(checkStates[live.checks]?.[1] ?? 'PR #{number}', { number: live.number })
        ]
  return element(
    'span',
    { class: 'live', 'data-live': live.kind === 'pr' ? (live.checks ?? 'open') : 'agent' },
    element('span', { 'aria-hidden': 'true' }, glyph),
    ` ${text}`
  )
}
