import { button, element, group, note, t } from './controls.js'

/** Shows both versions of a field saved elsewhere while the user was changing it. */
export function conflictPicker({ label, yours, theirs, keep, take }) {
  const version = (heading, value, action, choose, style) =>
    group(
      'stack',
      note(heading),
      element('p', { class: 'prose' }, value || t('(empty)')),
      button(action, choose, style)
    )
  return element(
    'div',
    { class: 'conflict', role: 'alert' },
    element(
      'strong',
      {},
      t('{field} was changed elsewhere while you were editing.', { field: label })
    ),
    group(
      'versions',
      version(t('Your change'), yours, t('Keep yours'), keep),
      version(t('Saved value'), theirs, t('Take theirs'), take)
    )
  )
}
