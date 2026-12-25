import { button, element } from './panel-element.js'
import { editorKeys, linksLost } from './row-prompts.js'

/** Names a collection, or asks before one is deleted. */
export function collectionForm(naming, { t, language, collection, save, cancel }) {
  if (naming.kind === 'delete') {
    const { name, size } = collection
    const question = [
      t(
        'Delete “{name}” ({size})? What it says about each resource is deleted. The resources stay saved.',
        { name, size }
      ),
      linksLost(collection.associations, { t, language })
    ]
      .filter(Boolean)
      .join(' ')
    return element(
      'div',
      { class: 'actions', role: 'group', 'aria-label': question },
      naming.changed
        ? element(
            'p',
            { class: 'problem', role: 'alert' },
            t('This collection changed somewhere else.')
          )
        : null,
      element('p', { class: 'question' }, question),
      button(t('Delete'), 'save', save, { class: 'danger' }),
      button(t('Cancel'), 'cancel', cancel, { class: 'quiet' })
    )
  }
  const input = element('input', {
    type: 'text',
    maxlength: '100',
    'data-control': 'name',
    input: () => {
      naming.name = input.value
      naming.operationId = crypto.randomUUID()
    },
    keydown: editorKeys(save, cancel)
  })
  input.value = naming.name
  return element(
    'div',
    { class: 'form' },
    element('label', { class: 'field' }, element('span', {}, t('Collection name')), input),
    naming.changed
      ? element(
          'p',
          { class: 'problem', role: 'alert' },
          t('This collection changed somewhere else. Your text is kept. Save again to use it.')
        )
      : null,
    element(
      'div',
      { class: 'actions' },
      button(t(naming.kind === 'create' ? 'Create' : 'Save'), 'save', save, { class: 'primary' }),
      button(t('Cancel'), 'cancel', cancel, { class: 'quiet' })
    )
  )
}
