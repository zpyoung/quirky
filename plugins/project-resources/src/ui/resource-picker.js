import { button, element } from './panel-element.js'
import { nameOf } from './resource-name.js'

export const MAX_PICKED = 50

/** `picking.rows` holds saved resources that the shown collection does not have yet. */
export function resourcePicker(picking, { t, add, more, cancel }) {
  const choices = picking.rows.map(({ entry }) => {
    const box = element('input', {
      type: 'checkbox',
      'data-control': `pick-${entry.id}`,
      change: () => {
        if (box.checked) {
          picking.chosen.add(entry.id)
        } else {
          picking.chosen.delete(entry.id)
        }
        picking.operationId = crypto.randomUUID()
      }
    })
    box.checked = picking.chosen.has(entry.id)
    return element('li', {}, element('label', { class: 'choice' }, box, nameOf(entry)))
  })
  const purpose = element('input', {
    type: 'text',
    maxlength: '300',
    'data-control': 'purpose',
    input: () => {
      picking.purpose = purpose.value
      picking.operationId = crypto.randomUUID()
    }
  })
  purpose.value = picking.purpose
  return element(
    'div',
    { class: 'form' },
    choices.length > 0
      ? element('ul', { class: 'choices', 'aria-label': t('Saved resources to add') }, ...choices)
      : element('p', { class: 'hint' }, t('Everything loaded here is already in this collection.')),
    picking.cursor ? button(t('Load more resources'), 'more', more) : null,
    element('label', { class: 'field' }, element('span', {}, t('Why they matter here')), purpose),
    element('p', { class: 'hint' }, t('You can change this for each resource after adding them.')),
    element(
      'div',
      { class: 'actions' },
      button(t('Add selected'), 'save', add, { class: 'primary' }),
      button(t('Cancel'), 'cancel', cancel, { class: 'quiet' })
    )
  )
}
