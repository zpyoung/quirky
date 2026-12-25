/** Text always becomes a text node, so nothing a user wrote is read as markup. */
export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === 'function') {
      node.addEventListener(key, value)
    } else if (value !== null) {
      node.setAttribute(key, value)
    }
  }
  node.append(...children.filter((child) => child !== null))
  return node
}

/** `control` names it within its row, so focus can return to it after a redraw. */
export const button = (label, control, click, attributes = {}) =>
  element('button', { type: 'button', 'data-control': control, click, ...attributes }, label)
