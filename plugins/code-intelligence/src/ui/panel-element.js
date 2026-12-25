/** Text always becomes a text node, so no name or path from a workspace is read as markup. */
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
