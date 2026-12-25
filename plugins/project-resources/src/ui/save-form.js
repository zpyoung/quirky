const find = (selector) => document.querySelector(selector)

/** The form that saves a link, text or a file, and says why when a collection is shown. */
export function createSaveForm(submit, files) {
  const form = find('#save-form')
  const kinds = { url: find('#save-link'), snippet: find('#save-text'), file: find('#save-file') }
  const contents = { url: find('#address'), snippet: find('#text'), file: find('#choose-file') }
  const fields = {
    url: find('#address-field'),
    snippet: find('#text-field'),
    file: find('#file-field')
  }
  const name = find('#name')
  const purpose = find('#purpose')
  const save = find('#save')
  let kind = 'url'

  const inputs = { content: () => contents[kind], name: () => name, purpose: () => purpose }
  const purposeField = find('#purpose-field')
  const capture = () => ({
    kind,
    address: contents.url.value,
    text: contents.snippet.value,
    name: name.value,
    purpose: purpose.value,
    file: files.capture()
  })

  function choose(next) {
    kind = next
    for (const [key, node] of Object.entries(kinds)) {
      node.setAttribute('aria-pressed', String(key === kind))
      fields[key].hidden = key !== kind
    }
  }
  for (const [key, node] of Object.entries(kinds)) {
    node.addEventListener('click', () => {
      choose(key)
      contents[key].focus()
    })
  }
  form.addEventListener('keydown', (event) => {
    const { target } = event
    const multiline = target.tagName === 'TEXTAREA'
    if (
      event.key !== 'Enter' ||
      event.isComposing ||
      ['BUTTON', 'SELECT'].includes(target.tagName)
    ) {
      return
    }
    if (!multiline || event.metaKey || event.ctrlKey) {
      event.preventDefault()
      submit()
    }
  })
  save.addEventListener('click', submit)

  function target() {
    switch (kind) {
      case 'url':
        return contents.url.value.trim() ? { kind, url: contents.url.value.trim() } : null
      case 'snippet':
        return contents.snippet.value.trim() ? { kind, text: contents.snippet.value } : null
      default:
        return files.target()
    }
  }

  return {
    show(visible, inCollection) {
      form.hidden = !visible
      files.render()
      purposeField.hidden = !inCollection
    },
    setBusy(busy) {
      save.disabled = busy
    },
    choose,
    focus: (input) => inputs[input]().focus(),
    /** What a save would send. */
    read: () => ({
      kind,
      target: target(),
      name: name.value.trim(),
      purpose: purpose.value.trim()
    }),
    /** Clears what was saved, but not text typed while the save was running. */
    clear(saved) {
      if (JSON.stringify(this.read()) === JSON.stringify(saved)) {
        name.value = purpose.value = ''
        if (kind === 'file') {
          files.clear()
        } else {
          contents[kind].value = ''
        }
      }
    },
    capture,
    restore(value) {
      if (kind === 'url' && Object.hasOwn(kinds, value.kind)) {
        choose(value.kind)
      }
      files.restore(value.file)
      contents.url.value ||= String(value.address ?? '')
      contents.snippet.value ||= String(value.text ?? '')
      name.value ||= String(value.name ?? '')
      purpose.value ||= String(value.purpose ?? '')
    }
  }
}
