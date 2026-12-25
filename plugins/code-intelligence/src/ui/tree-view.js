import { textOf } from './item-wording.js'
import { element } from './panel-element.js'

const SVG = 'http://www.w3.org/2000/svg'

/** Puts a parent level with its first child, so a path reads from left to right. */
function rowsOf(visible) {
  const rows = new Map()
  let last = 0
  for (const { item, position } of visible) {
    const row = item.parent && position === 1 ? rows.get(item.parent.id) : last + 1
    rows.set(item.id, row)
    last = Math.max(last, row)
  }
  return rows
}

/**
 * Draws the visible items as an indented list or as columns with lines between them. Both are the
 * same tree with the same items, names and keys, so neither view knows more than the other.
 */
export function createTreeView(root, { t, tree, lines, mark, activate, leave, moved }) {
  const nodes = new Map()
  let mode = 'list'
  let selected = null
  let typed = { text: '', at: 0 }

  function draw(node, { item, level, position, size }) {
    const { name, about } = textOf(item, t)
    const canOpen = tree.canOpen(item)
    const { status = null, words: recorded = [] } = mark(item) ?? {}
    node.className = `item ${item.kind}`
    const attributes = {
      'aria-level': level,
      'aria-posinset': position,
      'aria-setsize': size,
      'aria-selected': item.id === selected,
      'aria-expanded': canOpen ? item.open : null,
      'aria-busy': item.request ? 'true' : null,
      'data-observed': status,
      tabindex: item.id === selected ? 0 : -1
    }
    for (const [key, value] of Object.entries(attributes)) {
      if (value === null) {
        node.removeAttribute(key)
      } else {
        node.setAttribute(key, value)
      }
    }
    const words = [name, ...about, status, ...recorded].join('\n')
    if (node.dataset.words !== words) {
      node.dataset.words = words
      node.replaceChildren(
        element('span', { class: 'twist', 'aria-hidden': 'true' }),
        element('span', { class: 'name' }, name),
        element('span', { class: 'about' }, about.join(' · ')),
        ...(recorded.length > 0 ? [element('span', { class: 'mark' }, recorded.join(' · '))] : [])
      )
    }
  }

  function isRelated(item) {
    const chosen = selected === null ? null : tree.get(selected)
    // Above a path there is nothing to follow yet, so nothing is beside it.
    return (
      !chosen?.parent?.parent ||
      tree.ancestors(chosen).includes(item) ||
      tree.ancestors(item).includes(chosen)
    )
  }

  function connect(visible) {
    lines.replaceChildren()
    if (mode !== 'diagram') {
      return
    }
    lines.setAttribute('width', root.scrollWidth)
    lines.setAttribute('height', root.scrollHeight)
    for (const { item } of visible) {
      const from = item.parent && nodes.get(item.parent.id)
      const to = nodes.get(item.id)
      if (!from) {
        continue
      }
      const path = document.createElementNS(SVG, 'path')
      const [x1, y1] = [from.offsetLeft + from.offsetWidth, from.offsetTop + from.offsetHeight / 2]
      const [x2, y2] = [to.offsetLeft, to.offsetTop + to.offsetHeight / 2]
      const middle = (x1 + x2) / 2
      path.setAttribute('d', `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`)
      path.setAttribute('class', isRelated(item) ? 'line' : 'line dim')
      lines.append(path)
    }
  }

  function render() {
    const visible = tree.visible()
    const ids = new Set(visible.map(({ item }) => item.id))
    if (selected !== null && !ids.has(selected)) {
      // What was selected is gone or folded away, so its nearest place that is still shown takes over.
      const parts = [...ids].filter((id) => selected.startsWith(`${id}/`))
      selected = parts.sort((a, b) => b.length - a.length)[0] ?? null
      moved()
    }
    const held = root.contains(document.activeElement)
    for (const [id, node] of nodes) {
      if (!ids.has(id)) {
        node.remove()
        nodes.delete(id)
      }
    }
    const rows = rowsOf(visible)
    for (const [at, row] of visible.entries()) {
      const { id } = row.item
      let node = nodes.get(id)
      if (!node) {
        node = element('div', { role: 'treeitem' })
        node.dataset.id = id
        nodes.set(id, node)
      }
      draw(node, row)
      node.classList.toggle('dim', !isRelated(row.item))
      node.style.setProperty('--level', row.level)
      node.style.setProperty('--row', rows.get(id))
      // Nodes that stay keep their place in the document, and with it the focus.
      if (root.children[at] !== node) {
        root.insertBefore(node, root.children[at] ?? null)
      }
    }
    const [first] = visible
    if (first && selected === null) {
      nodes.get(first.item.id).tabIndex = 0
    }
    if (held && !root.contains(document.activeElement)) {
      nodes.get(selected ?? first?.item.id)?.focus({ preventScroll: true })
    }
    connect(visible)
  }

  function select(id, { focus = false } = {}) {
    selected = id
    render()
    moved()
    const node = nodes.get(selected)
    if (focus && node) {
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  const itemOf = (event) => tree.get(event.target.closest?.('[role="treeitem"]')?.dataset.id ?? '')

  function byLetter(visible, at, key) {
    const now = performance.now()
    typed = { text: now - typed.at < 700 ? typed.text + key : key, at: now }
    const after = [...visible.slice(at + 1), ...visible.slice(0, at + 1)]
    const names = typed.text.length > 1 ? [visible[at], ...after] : after
    return names.find(({ item }) =>
      textOf(item, t).name.toLowerCase().startsWith(typed.text.toLowerCase())
    )
  }

  root.addEventListener('keydown', (event) => {
    const item = itemOf(event)
    if (!item || event.altKey || event.ctrlKey || event.metaKey) {
      return
    }
    const visible = tree.visible()
    const at = visible.findIndex((row) => row.item === item)
    const go = (row) => row && select(row.item.id, { focus: true })
    const child = () => visible[at + 1]?.item.parent === item && visible[at + 1]
    const actions = {
      ArrowDown: () => go(visible[at + 1]),
      ArrowUp: () => (at === 0 ? leave() : go(visible[at - 1])),
      Home: () => go(visible[0]),
      End: () => go(visible.at(-1)),
      ArrowRight: () => (tree.canOpen(item) && !item.open ? void tree.open(item) : go(child())),
      ArrowLeft: () =>
        item.open ? tree.close(item) : go(visible.find((row) => row.item === item.parent)),
      Enter: () => activate(item),
      ' ': () => activate(item)
    }
    const act =
      actions[event.key] ??
      (event.key.length === 1 ? () => go(byLetter(visible, at, event.key)) : null)
    if (act) {
      event.preventDefault()
      act()
    }
  })
  root.addEventListener('focusin', (event) => {
    const item = itemOf(event)
    if (item && item.id !== selected) {
      select(item.id)
    }
  })
  root.addEventListener('click', (event) => {
    const item = itemOf(event)
    if (item) {
      select(item.id, { focus: true })
      activate(item)
    }
  })
  new ResizeObserver(() => connect(tree.visible())).observe(root)

  return {
    render,
    select,
    selected: () => (selected === null ? null : tree.get(selected)),
    clear() {
      selected = null
      render()
      moved()
    },
    focusFirst() {
      const [first] = tree.visible()
      if (first) {
        select(selected ?? first.item.id, { focus: true })
      }
    },
    mode: () => mode,
    setMode(next) {
      mode = next
      root.classList.toggle('diagram', next === 'diagram')
      render()
    }
  }
}
