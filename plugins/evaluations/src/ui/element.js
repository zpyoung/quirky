export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'onclick' || name === 'onchange') {
      node.addEventListener(name.slice(2), value)
    } else if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(name, value === true ? '' : String(value))
    }
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined))
  return node
}

/** `named` makes the first cell of a row its name, which a screen reader says with each value. */
export function table(label, headings, rows, caption = null, named = false) {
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
            cells.map((cell, index) =>
              named && index === 0 ? el('th', { scope: 'row' }, cell) : el('td', {}, cell)
            )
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

/** One line of text under its label. Its ID is also its focus key. */
export const textField = (id, text, attributes = {}) =>
  el(
    'div',
    {},
    el('label', { for: id }, text),
    el('input', { id, type: 'text', autocomplete: 'off', 'data-focus': id, ...attributes })
  )
