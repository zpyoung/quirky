/** The async clipboard API is blocked in the sandboxed frame of a panel, so this copies a selection. */
export function copyText(text) {
  const focused = document.activeElement
  const area = document.createElement('textarea')
  area.className = 'copy-source'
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
