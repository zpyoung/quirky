function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === 'function') {
      node.addEventListener(key, value)
    } else {
      node.setAttribute(key, value)
    }
  }
  node.append(...children)
  return node
}

const button = (label, click, attributes = {}) =>
  element('button', { type: 'button', click, ...attributes }, label)

export const nameOf = (entry) => entry.user.label ?? entry.source.name

function kindOf({ source }, t) {
  if (source.kind === 'tracker') {
    return t({ issue: 'Issue', pr: 'Pull request', mr: 'Merge request' }[source.itemType])
  }
  if (source.kind === 'live') {
    return t('Live resource')
  }
  return t(
    { link: 'Link', 'project-path': 'Project path', 'workspace-path': 'Workspace path' }[
      source.kind
    ]
  )
}

function renameEditor(entry, editing, { t, save, cancel }) {
  const input = element('input', {
    type: 'text',
    maxlength: '200',
    'aria-label': t('Name'),
    placeholder: entry.source.name,
    input: () => {
      editing.draft = input.value
      editing.operationId = crypto.randomUUID()
    },
    keydown: (event) => {
      if (event.isComposing) {
        return
      }
      if (event.key === 'Enter') {
        save()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    }
  })
  input.value = editing.draft
  return element(
    'div',
    { class: 'editor' },
    input,
    button(t('Save'), save, { class: 'primary' }),
    button(t('Cancel'), cancel, { class: 'quiet' })
  )
}

function removalQuestion(entry, removing, { t, remove, cancel }) {
  const question = removing.changed
    ? t('This changed to “{name}” somewhere else. Remove it anyway?', { name: nameOf(entry) })
    : t("Remove this from the list? The original isn't changed.")
  return element(
    'div',
    { class: 'editor', role: 'group', 'aria-label': question },
    element('p', { class: 'question' }, question),
    button(t('Remove'), remove, { class: 'danger', 'data-confirm': '' }),
    button(t('Cancel'), cancel, { class: 'quiet' })
  )
}

/** `open` is the row's rename or removal in progress, if it has one. */
export function resourceRow(entry, open, actions) {
  const { t } = actions
  const name = nameOf(entry)
  const { url } = entry.source
  const about = element(
    'div',
    { class: 'about' },
    url ? element('a', { href: url }, name) : element('strong', {}, name),
    element(
      'p',
      { class: 'meta' },
      entry.user.label ? `${kindOf(entry, t)} · ${entry.source.name}` : kindOf(entry, t)
    )
  )
  const row = element('li', { 'data-resource': entry.id })
  if (open?.kind === 'rename') {
    row.append(renameEditor(entry, open, actions))
    if (open.changed) {
      const text =
        'This was renamed “{name}” somewhere else. Your text is kept. Save again to use it.'
      row.append(element('p', { class: 'problem', role: 'alert' }, t(text, { name })))
    }
    return row
  }
  row.append(element('div', { class: 'row' }, about))
  if (open?.kind === 'remove') {
    row.append(removalQuestion(entry, open, actions))
  } else if (actions.canEdit) {
    row.firstChild.append(
      button(t('Rename'), actions.startRename, {
        class: 'quiet',
        'aria-label': t('Rename {name}', { name })
      }),
      button(t('Remove'), actions.startRemove, {
        class: 'quiet',
        'aria-label': t('Remove {name}', { name })
      })
    )
  }
  return row
}
