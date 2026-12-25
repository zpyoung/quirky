import { refusalMessage } from './refusal-messages.js'
import { readRows } from './resource-pages.js'
import { MAX_PICKED, resourcePicker } from './resource-picker.js'

/** Adds saved resources to the shown collection, all of them or none. */
export function createCollectionPicking(panel, node) {
  const { t, state, say, change, read, unreachable } = panel
  /** `{rows, chosen, cursor, purpose, revision, operationId}`. */
  let open = null

  const holdsDraft = () => Boolean(open && (open.chosen.size > 0 || open.purpose.trim()))
  const focus = () => node.querySelector('input, button')?.focus()

  function render() {
    node.hidden = !open
    const name = document.activeElement?.dataset.control
    const held = node.contains(document.activeElement)
    node.replaceChildren(
      ...(open
        ? [
            resourcePicker(open, {
              t,
              add: () => void commit(),
              more: () => void load(open.rows.length + 1),
              cancel: close
            })
          ]
        : [])
    )
    if (open && held) {
      const same = [...node.querySelectorAll('[data-control]')].find(
        (control) => control.dataset.control === name
      )
      if (same) {
        same.focus()
      } else {
        focus()
      }
    }
  }

  async function begin() {
    if (panel.isBusy() || open) {
      focus()
      return
    }
    open = {
      rows: [],
      chosen: new Set(),
      cursor: null,
      purpose: '',
      operationId: crypto.randomUUID()
    }
    say('')
    const begun = open
    if (await load(1)) {
      focus()
    } else if (open === begun) {
      open = null
    }
  }

  function close() {
    if (panel.isBusy()) {
      return
    }
    open = null
    render()
    document.querySelector('#pick').focus()
  }

  /** Reads what the collection doesn't have yet, until there are `wanted` choices. */
  async function load(wanted) {
    const sent = open
    const { key, collectionId } = state
    let page = null
    try {
      page = await readRows(key, null, {
        wanted,
        keep: ({ placements }) => !placements.some((place) => place.collectionId === collectionId)
      })
    } catch {
      page = null
    }
    if (open !== sent) {
      return false
    }
    if (!page?.ok) {
      say(page ? refusalMessage(page.code) : unreachable, true)
      return false
    }
    const { rows, cursor } = page.value
    const available = new Set(rows.map(({ entry }) => entry.id))
    Object.assign(sent, {
      rows,
      cursor,
      chosen: new Set([...sent.chosen].filter((id) => available.has(id)))
    })
    render()
    return true
  }

  async function commit() {
    const sent = open
    const purpose = sent.purpose.trim()
    const missing = [
      [sent.chosen.size === 0, 'Choose at least one resource.'],
      [sent.chosen.size > MAX_PICKED, 'Choose up to 50 resources at a time.'],
      [!purpose, 'Say why they matter in this collection.']
    ].find(([fails]) => fails)
    if (missing) {
      say(missing[1], true)
      return
    }
    const { collection } = state
    if (!collection) {
      return
    }
    // A retry after a lost reply names the same revision, even if the list was read again.
    sent.revision ??= collection.revision
    const members = sent.rows
      .filter(({ entry }) => sent.chosen.has(entry.id))
      .map(({ entry }) => ({ resourceId: entry.id, purpose }))
    const result = await change('collections.add', {
      operationId: sent.operationId,
      id: collection.id,
      expectedRevision: sent.revision,
      members
    })
    if (!result || open !== sent) {
      return
    }
    if (result.ok) {
      open = null
      render()
      if (await read()) {
        document.querySelector('#pick').focus()
        say('Added {count} to “{name}”.', false, {
          count: members.length,
          name: collection.name
        })
      }
      return
    }
    sent.operationId = crypto.randomUUID()
    sent.revision = null
    if (['revision_conflict', 'already_in_collection', 'not_found'].includes(result.code)) {
      if ((await read()) && open === sent && (await load(Math.max(sent.rows.length, 1)))) {
        say('Something changed somewhere else. Check what is selected and add it again.', true)
      }
    } else {
      say(refusalMessage(result.code), true)
    }
  }

  return {
    begin: () => void begin(),
    holdsDraft,
    focus,
    reset() {
      open = null
      render()
    }
  }
}
