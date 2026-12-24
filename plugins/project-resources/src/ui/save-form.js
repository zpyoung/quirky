const find = (selector) => document.querySelector(selector)

/** The form that saves a link or a text snippet, and says why when a collection is shown. */
export function createSaveForm(submit) {
  const form = find('#save-form')
  const kinds = { url: find('#save-link'), snippet: find('#save-text') }
  const contents = { url: find('#address'), snippet: find('#text') }
  const fields = { url: find('#address-field'), snippet: find('#text-field') }
  const name = find('#name')
  const purpose = find('#purpose')
  const save = find('#save')
  let kind = 'url'

  const inputs = { content: () => contents[kind], purpose: () => purpose }
  const purposeField = find('#purpose-field')
  const capture = () => ({
    kind,
    address: contents.url.value,
    text: contents.snippet.value,
    name: name.value,
    purpose: purpose.value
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
    if (event.key !== 'Enter' || event.isComposing || target.tagName === 'BUTTON') {
      return
    }
    if (!multiline || event.metaKey || event.ctrlKey) {
      event.preventDefault()
      submit()
    }
  })
  save.addEventListener('click', submit)

  return {
    show(visible, inCollection) {
      form.hidden = !visible
      purposeField.hidden = !inCollection
    },
    setBusy(busy) {
      save.disabled = busy
    },
    focus: (input) => inputs[input]().focus(),
    /** What a save would send. */
    read: () => ({
      kind,
      content: kind === 'url' ? contents.url.value.trim() : contents.snippet.value,
      name: name.value.trim(),
      purpose: purpose.value.trim()
    }),
    /** Clears what was saved, but not text typed while the save was running. */
    clear(saved) {
      if (JSON.stringify(this.read()) === JSON.stringify(saved)) {
        contents[kind].value = name.value = purpose.value = ''
      }
    },
    capture,
    restore(value) {
      if (value.kind === 'snippet') {
        choose('snippet')
      }
      contents.url.value ||= String(value.address ?? '')
      contents.snippet.value ||= String(value.text ?? '')
      name.value ||= String(value.name ?? '')
      purpose.value ||= String(value.purpose ?? '')
    }
  }
}
