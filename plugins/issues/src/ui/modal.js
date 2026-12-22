import { element } from './controls.js'

let current

/** One modal at a time, outside the view so a busy view never disables it. */
export function openModal(label, ...content) {
  closeModal()
  const opener = document.activeElement
  const status = element('p', { role: 'status', class: 'modal-status' })
  const node = element('dialog', { 'aria-label': label }, ...content, status)
  node.addEventListener('close', () => {
    node.remove()
    if (current?.node === node) {
      current = undefined
    }
    if (opener?.isConnected) {
      opener.focus()
    }
  })
  current = { node, status }
  document.querySelector('main').append(node)
  node.showModal()
  return node
}

export function closeModal() {
  const open = current
  current = undefined
  open?.node.close()
  open?.node.remove()
}

export const modalStatus = () => current?.status
