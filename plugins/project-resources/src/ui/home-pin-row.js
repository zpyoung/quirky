import { isOrigin } from './capture-description.js'
import { isFile } from './file-description.js'
import { button, element } from './panel-element.js'
import { nameOf } from './resource-name.js'
import { desktopHandoff, kindOf, sourceState } from './resource-row.js'

/** The buttons that change where a pin is. They only show while the user arranges the pins. */
function placeButtons(pin, quiet, { t, shelves, neighbors, moveUp, moveDown, place, unpin }) {
  const { entry, shelf } = pin
  const { first, last } = neighbors(pin)
  const choice = element(
    'select',
    {
      'data-control': `shelf:${entry.id}`,
      'aria-label': t('Where to show {name}', { name: nameOf(entry) }),
      change: () => place(pin, choice.value)
    },
    ...shelves.map(({ value, name }) => element('option', { value }, name))
  )
  choice.value = shelf
  return [
    quiet('Move up', 'up', () => moveUp(pin), 'Move {name} up', { disabled: first ? '' : null }),
    quiet('Move down', 'down', () => moveDown(pin), 'Move {name} down', {
      disabled: last ? '' : null
    }),
    choice,
    quiet('Unpin', 'unpin', () => unpin(pin), 'Unpin {name}')
  ]
}

export function homePinRow(pin, view) {
  const { t, canEdit, arranging, copy, details, openSource, liveNode } = view
  const { entry } = pin
  const { source, excerpt } = entry
  const name = nameOf(entry)
  const text = source.text ?? excerpt ?? null
  const opens = canEdit && (isFile(entry) || isOrigin(entry))
  const quiet = (label, control, click, describe, more = {}) =>
    button(t(label), `${control}:${entry.id}`, click, {
      class: 'quiet',
      'aria-label': t(describe, { name }),
      ...more
    })
  return element(
    'li',
    { 'data-pin': entry.id },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        source.url
          ? element('a', { href: source.url, 'data-control': `link:${entry.id}` }, name)
          : element('strong', {}, name),
        element('p', { class: 'meta kind' }, kindOf(entry, t)),
        sourceState(pin, view),
        desktopHandoff(entry, view),
        liveNode(pin),
        text ? element('pre', { class: 'snippet' }, text) : null
      ),
      element(
        'div',
        { class: 'actions' },
        opens ? quiet('Open', 'open', () => openSource(pin), 'Open {name}') : null,
        text ? quiet('Copy text', 'copy', () => copy(text), 'Copy text of {name}') : null,
        quiet('Details', 'details', () => details(pin), 'Details of {name}'),
        ...(arranging ? placeButtons(pin, quiet, view) : [])
      )
    )
  )
}
