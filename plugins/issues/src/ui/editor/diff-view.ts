import { element } from '../controls.js'
import { t } from './editor-text'
import { diffLines } from './line-diff'

/** An inline line diff; each changed line carries a sign and a spoken word, not only a color. */
export function diffView(before: string, after: string): HTMLElement {
  const signs = { same: ' ', removed: '−', added: '+' }
  const spoken = { same: '', removed: t('Removed:'), added: t('Added:') }
  return element(
    'div',
    { class: 'wf-diff', role: 'group', tabindex: '0', 'aria-label': t('Changes') },
    diffLines(before, after).map(({ kind, text }) =>
      element(
        'div',
        { class: kind },
        element('span', { 'aria-hidden': 'true' }, signs[kind]),
        spoken[kind] && element('span', { class: 'wf-spoken' }, spoken[kind]),
        element('span', {}, text)
      )
    )
  )
}
