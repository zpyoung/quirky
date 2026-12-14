import { t, button, code, element, group, heading, note } from './controls.js'

export function markDraft(editor, record, revision) {
  editor.dataset.draft = record ?? ''
  editor.dataset.revision = String(revision ?? '')
}

export function bindDraft(view, drafts, key) {
  const editor = view.querySelector('form[data-draft]')
  if (!editor) {
    return
  }
  const { draft: record, revision } = editor.dataset
  const original = Object.fromEntries(new FormData(editor))
  function preserve() {
    const edits = [...new FormData(editor)].filter(([name, value]) => original[name] !== value)
    if (!edits.length) {
      delete drafts[key]
      return
    }
    drafts[key] = { record, revision, changes: Object.fromEntries(edits) }
  }
  editor.addEventListener('input', preserve)
  editor.addEventListener('change', preserve)
  const saved = drafts[key]
  if (!saved?.changes) {
    return
  }
  const changes = [...editor.querySelectorAll('[name]')].filter(
    ({ name }) => typeof saved.changes[name] === 'string' && original[name] !== saved.changes[name]
  )
  function apply() {
    for (const control of changes) {
      control.value = saved.changes[control.name]
    }
    for (const control of changes) {
      control.dispatchEvent(new Event('change', { bubbles: true }))
    }
    preserve()
  }
  if (record === saved.record && revision === saved.revision) {
    apply()
    return
  }
  if (!changes.length) {
    delete drafts[key]
    return
  }
  editor.inert = true
  const canApply = record === saved.record && changes.every((control) => !control.readOnly)
  function resume(useDraft) {
    editor.inert = false
    review.remove()
    if (useDraft) {
      apply()
    } else {
      delete drafts[key]
    }
    changes[0].focus()
  }
  const review = element(
    'article',
    { role: 'alert', tabindex: '-1', 'data-autofocus': true },
    heading(t('Review your draft')),
    note(
      canApply
        ? t(
            'The saved version changed while you were editing. Compare your changes before applying them. You can still edit before saving.'
          )
        : t(
            'This draft cannot be applied to the current record. Copy any text you want to keep before discarding it.'
          )
    ),
    changes.map((control) =>
      group(
        'stack',
        element('strong', {}, control.getAttribute('aria-label') ?? control.name),
        note(t('Saved value')),
        code(original[control.name] || t('(empty)')),
        note(t('Your change')),
        code(saved.changes[control.name] || t('(empty)'))
      )
    ),
    group(
      'actions',
      canApply && button(t('Apply my changes'), () => resume(true), 'primary'),
      button(t('Discard draft'), () => resume(false))
    )
  )
  editor.before(review)
}
