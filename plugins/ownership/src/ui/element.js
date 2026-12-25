export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (['onclick', 'onchange', 'oninput'].includes(name)) {
      node.addEventListener(name.slice(2), value)
    } else if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(name, value === true ? '' : String(value))
    }
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined))
  return node
}

export function table(label, headings, rows, caption) {
  return el(
    'div',
    {
      class: 'table-scroll',
      role: 'region',
      'aria-label': label,
      'data-focus': `table:${label}`,
      tabindex: 0
    },
    el(
      'table',
      {},
      caption ? el('caption', {}, caption) : null,
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          headings.map((text) => el('th', { scope: 'col' }, text))
        )
      ),
      el(
        'tbody',
        {},
        rows.map((cells) =>
          el(
            'tr',
            {},
            cells.map((cell) => el('td', {}, cell))
          )
        )
      )
    )
  )
}

export function facts(entries) {
  return el(
    'dl',
    { class: 'facts' },
    entries.filter(Boolean).flatMap(([term, value]) => [el('dt', {}, term), el('dd', {}, value)])
  )
}
