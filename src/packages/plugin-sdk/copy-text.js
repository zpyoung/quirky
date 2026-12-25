/** The async clipboard API is blocked in a panel's sandboxed frame, so this copies a selection. */
export function copyText(text) {
  const focused = document.activeElement
  const area = document.createElement('textarea')
  Object.assign(area.style, { position: 'fixed', opacity: '0' })
  area.value = text
  document.body.append(area)
  area.focus({ preventScroll: true })
  area.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
    focused?.focus({ preventScroll: true })
  }
}
