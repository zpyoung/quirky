import { collectionForm } from './collection-form.js'
import { refusalMessage } from './refusal-messages.js'

const DONE = {
  create: 'Collection created.',
  rename: 'Collection renamed.',
  delete: 'Collection deleted.'
}

/** Creates, renames or deletes a collection. */
export function createCollectionNaming(panel, node) {
  const { t, language, state, say, change, read, show } = panel
  /** `{kind, name, revision, changed, operationId}`. */
  let open = null

  const startingName = () => (open.kind === 'rename' ? state.collection?.name : '')
  const holdsDraft = () => Boolean(open && open.kind !== 'delete' && open.name !== startingName())

  const linkIds = () => state.collection.associations.map(({ id }) => id)

  function render() {
    node.hidden = !open
    node.replaceChildren(
      ...(open
        ? [
            collectionForm(open, {
              t,
              language,
              collection: state.collection,
              save: () => void commit(),
              cancel: close
            })
          ]
        : [])
    )
  }

  function focus() {
    node.querySelector(open.kind === 'delete' ? '[data-control="save"]' : 'input').focus()
  }

  function begin(kind) {
    if (panel.isBusy()) {
      return
    }
    panel.leaveDrafts(() => {
      const { collection } = state
      open = {
        kind,
        name: kind === 'rename' ? collection.name : '',
        revision: collection?.revision,
        changed: false,
        operationId: crypto.randomUUID()
      }
      say('')
      render()
      focus()
    }, [editor])
  }

  function close() {
    if (panel.isBusy()) {
      return
    }
    const { kind } = open
    open = null
    render()
    document.querySelector(kind === 'create' ? '#new-collection' : `#${kind}-collection`).focus()
  }

  async function commit() {
    const sent = open
    const name = sent.name.trim()
    if (sent.kind !== 'delete' && !name) {
      say('Enter a name for the collection.', true)
      focus()
      return
    }
    if (sent.kind === 'rename') {
      await send(sent, { name })
    } else {
      // These show another list, which would close an edit in this one.
      panel.leaveDrafts(
        () =>
          void send(sent, sent.kind === 'create' ? { name } : { confirmedAssociations: linkIds() }),
        panel.editors.filter((other) => other !== editor)
      )
    }
  }

  async function send(sent, input) {
    const result = await change(`collections.${sent.kind}`, {
      operationId: sent.operationId,
      ...(sent.kind === 'create'
        ? {}
        : { id: state.collectionId, expectedRevision: sent.revision }),
      ...input
    })
    if (!result || open !== sent) {
      return
    }
    if (result.ok) {
      open = null
      render()
      const shown = {
        create: () => show(state.key, result.value.collection.id),
        rename: () => read(),
        delete: () => show(state.key)
      }
      if (await shown[sent.kind]()) {
        document.querySelector('#collection').focus()
        say(DONE[sent.kind])
      }
      return
    }
    sent.operationId = crypto.randomUUID()
    if (result.code === 'revision_conflict') {
      if ((await read()) && open === sent) {
        Object.assign(sent, { revision: state.collection.revision, changed: true })
        render()
        focus()
      }
    } else if (result.code === 'placements_changed') {
      state.collection.associations = result.associations
      sent.changed = true
      render()
      focus()
    } else if (result.code === 'not_found') {
      await read()
    } else {
      say(refusalMessage(result.code), true)
    }
  }

  const editor = {
    begin,
    holdsDraft,
    focus,
    reset() {
      open = null
      render()
    }
  }
  return editor
}
