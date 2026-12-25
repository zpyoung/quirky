import { changeChildren } from './compared-items.js'

/** The two ways a path goes from the code that answers a capability. */
const PATHS = ['used_by', 'leads_to']

/** What says something and leads nowhere. */
const LEAVES = ['source', 'note', 'more', 'outcome', 'evidence', 'omission']

const keyOf = (start) => JSON.stringify(start)

/**
 * Everything the panel has loaded, from systems down to cited source. Each item is asked for when
 * it is opened, one page at a time, and both views draw what `visible` lists.
 */
export function createExplorerTree({ ask, cancel, changed }) {
  let items = new Map()
  let roots = []
  /** Raised when the tree starts over, so an answer for the old one is dropped. */
  let epoch = 0
  let directions = PATHS

  function add(parent, name, fields) {
    const id = parent ? `${parent.id}/${name}` : name
    const known = items.get(id)
    if (known) {
      return known
    }
    const item = { id, parent, open: false, children: null, request: null, ...fields }
    items.set(id, item)
    return item
  }

  const note = (parent, code, values = {}) =>
    add(parent, `note:${code}`, { kind: 'note', code, values })
  const more = (parent, next) => add(parent, 'more', { kind: 'more', next })

  function drop(item) {
    for (const child of item.children ?? []) {
      drop(child)
    }
    stop(item)
    items.delete(item.id)
  }

  function stop(item) {
    if (item.request) {
      cancel(item.request)
      item.request = null
    }
  }

  /** Swaps the children that say how a list goes on for what a reply brought. */
  function fill(item, children) {
    const kept = (item.children ?? []).filter(({ kind }) => kind !== 'more' && kind !== 'note')
    for (const old of item.children ?? []) {
      if (!kept.includes(old)) {
        drop(old)
      }
    }
    item.children = [...new Set([...kept, ...children()])]
  }

  function reset() {
    epoch += 1
    for (const { request } of items.values()) {
      if (request) {
        cancel(request)
      }
    }
    items = new Map()
    roots = []
  }

  /** The place an item stands for, to notice when a path comes back to it. */
  function isAbove(item, start) {
    const key = keyOf(start)
    for (let at = item; at; at = at.parent) {
      if (at.start && keyOf(at.start) === key) {
        return true
      }
    }
    return false
  }

  const sourcesOf = (item, citations) => {
    const seen = new Set()
    return citations.flatMap((citation) => {
      const [line, , endLine] = citation.range
      const name = `at:${citation.path}:${line}:${endLine}`
      // The same lines can register a handler and be the handler.
      return seen.has(name) ? [] : (seen.add(name), [add(item, name, { kind: 'source', citation })])
    })
  }

  const pathsOf = (item) =>
    directions.map((direction) => add(item, direction, { kind: 'path', direction }))

  function handlerItems(item, { handlers, limits }) {
    const choices = handlers.map((handler, at) =>
      add(item, `handler:${handler.site ? keyOf(handler.next ?? handler.site) : at}`, {
        kind: 'handler',
        handler,
        choices: handlers.length,
        // Without a place in the code, only the contract itself can be asked about.
        start: handler.next ?? item.start
      })
    )
    return [
      ...(handlers.length > 1 ? [note(item, 'choose', { count: handlers.length })] : []),
      ...choices,
      ...(handlers.length === 0 ? [note(item, 'no_handler')] : []),
      ...limits.map((limit) => note(item, limit))
    ]
  }

  function stepItems(item, answer) {
    const { steps, cursor, limits, dynamicCalls } = answer
    const direction = item.direction
    const found = steps.map((step) => {
      const cycle = step.next !== null && isAbove(item, step.next)
      return add(item, `step:${step.id}`, {
        kind: 'step',
        direction,
        step,
        cycle: cycle || step.stop === 'cycle',
        start: cycle ? null : step.next
      })
    })
    const last = !cursor
    const shown = [...(item.children ?? []).filter(({ kind }) => kind === 'step'), ...found]
    return [
      ...found,
      ...(cursor ? [more(item, cursor)] : []),
      ...(last && shown.length === 0 && item.kind === 'path'
        ? [note(item, `no_${direction}`)]
        : []),
      ...(last ? limits.map((limit) => note(item, limit, { count: shown.length })) : []),
      ...(last && dynamicCalls > 0 ? [note(item, 'dynamic_calls', { count: dynamicCalls })] : [])
    ]
  }

  /** Asks for the children of an item. False when the reply was no longer wanted or never came. */
  async function load(item, command, input, take) {
    const turn = epoch
    stop(item)
    const request = crypto.randomUUID()
    item.request = request
    changed()
    const answer = await ask(command, { ...input, requestId: request })
    if (turn !== epoch || item.request !== request) {
      return false
    }
    item.request = null
    const ok = answer?.status === 'ok'
    // `cancelled` here means the plugin stopped, since a question the user left is dropped above.
    fill(item, () => (ok ? take(answer) : [note(item, answer?.reason ?? 'unreachable')]))
    item.failed = !ok
    changed()
    return ok
  }

  const loadSteps = (item, start, cursor) =>
    load(
      item,
      'explorer.steps',
      { start, direction: item.direction, ...(cursor ? { cursor } : {}) },
      (answer) => stepItems(item, answer)
    )

  /** What opening an item asks for, or null when its children are known. */
  function loading(item) {
    switch (item.kind) {
      case 'capability':
        return load(item, 'explorer.handlers', { start: item.start }, (answer) =>
          handlerItems(item, answer)
        )
      case 'path':
        return loadSteps(item, item.parent.start)
      case 'step':
        fill(item, () => sourcesOf(item, item.step.citations))
        return item.start ? loadSteps(item, item.start) : null
      case 'handler':
        fill(item, () => [
          ...sourcesOf(item, item.handler.citations),
          ...(item.handler.next ? pathsOf(item) : pathsOf(item).slice(0, 1))
        ])
        return null
      case 'change':
        fill(item, () => changeChildren(item, add))
        return null
      case 'side':
        fill(item, () => sourcesOf(item, item.change[item.side]?.citations ?? []))
        return null
      case 'place':
        fill(item, () => pathsOf(item))
        return null
      default:
        return null
    }
  }

  const canOpen = ({ kind, side, change }) =>
    !LEAVES.includes(kind) && (kind !== 'side' || change[side] !== null)

  async function open(item) {
    if (!canOpen(item) || item.open) {
      return true
    }
    item.open = true
    if (item.children !== null && !item.failed) {
      changed()
      return true
    }
    const answered = loading(item)
    changed()
    const loaded = answered === null || (await answered)
    // One handler leaves nothing to choose. With twins, the user says which one to follow.
    const [only, ...others] = (item.children ?? []).filter(({ kind }) => kind === 'handler')
    if (loaded && item.kind === 'capability' && item.open && only && others.length === 0) {
      await open(only)
    }
    return loaded
  }

  function close(item) {
    item.open = false
    if (item.request) {
      // Nobody waits for this page any more. Opening the item again asks anew.
      stop(item)
      item.failed = true
    }
    changed()
  }

  async function goOn(item) {
    const { parent, next } = item
    return parent.kind === 'path' || parent.kind === 'step'
      ? loadSteps(parent, parent.kind === 'path' ? parent.parent.start : parent.start, next)
      : false
  }

  function visible() {
    const rows = []
    const walk = (list, level) => {
      for (const [at, item] of list.entries()) {
        rows.push({ item, level, position: at + 1, size: list.length })
        if (item.open) {
          walk(item.children ?? [], level + 1)
        }
      }
    }
    walk(roots, 1)
    return rows
  }

  const ancestors = (item) => (item.parent ? [...ancestors(item.parent), item] : [item])

  return {
    reset,
    visible,
    ancestors,
    open,
    close,
    goOn,
    canOpen,
    get: (id) => items.get(id) ?? null,
    follow(direction) {
      directions = direction ? [direction] : PATHS
    },
    /** Adds a page of capabilities under their systems. Two pages can share one. */
    addCapabilities(capabilities) {
      for (const capability of capabilities) {
        const { kind, name } = capability.group
        const group = add(null, `${kind}:${name}`, { kind: 'group', group: capability.group })
        if (!roots.includes(group)) {
          Object.assign(group, { open: true, children: [] })
          roots.push(group)
        }
        const { id, start } = capability
        const item = add(group, id, { kind: 'capability', capability, start })
        if (!group.children.includes(item)) {
          group.children.push(item)
        }
      }
    },
    /** Shows only the code that a review or a turn points at. */
    showStarts(starts) {
      reset()
      const places = starts.map((start) =>
        'transport' in start
          ? add(null, keyOf(start), { kind: 'capability', capability: start, start })
          : add(null, keyOf(start), { kind: 'place', start })
      )
      // A review can name the same place twice.
      roots = [...new Set(places)]
    },
    /** Adds a page of what behaves differently, above what the comparison left out. */
    addChanges(changes, omissions) {
      const kept = roots.filter(({ kind }) => kind === 'change')
      const added = changes.map((change) =>
        add(null, `change:${change.id}`, { kind: 'change', change })
      )
      const said = omissions.map((text, at) =>
        add(null, `omission:${at}`, { kind: 'omission', text })
      )
      roots = [...new Set([...kept, ...added, ...said])]
    },
    count: () =>
      [...items.values()].filter(({ kind }) => kind === 'capability' || kind === 'change').length,
    openIds: () => visible().flatMap(({ item }) => (item.open ? [item.id] : [])),
    /** Opens what was open before, from the top down. What the index no longer has stays closed. */
    async restore(ids) {
      const turn = epoch
      const wanted = new Set(ids)
      for (const { item } of visible()) {
        if (item.kind === 'group' && !wanted.has(item.id)) {
          item.open = false
        }
      }
      for (const id of ids) {
        const item = items.get(id)
        if (item) {
          await open(item)
        }
        if (turn !== epoch) {
          return
        }
      }
    }
  }
}
