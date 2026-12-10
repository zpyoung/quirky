export function holdTerminalToolbarKey(nativeEvent: unknown, release: () => void): () => void {
  const key = nativeEvent instanceof KeyboardEvent ? nativeEvent.key : null
  const target = nativeEvent instanceof Event ? nativeEvent.target : null
  const releaseLostKey = () => {
    release()
    if (key !== null && target instanceof HTMLElement) {
      // RN Web otherwise keeps the old keyboard press active on this button.
      target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
    }
  }
  const keyUp = (event: KeyboardEvent) => {
    if (event.key === key && event.target !== target) {
      releaseLostKey()
    }
  }
  window.addEventListener('blur', releaseLostKey)
  if (key !== null && target instanceof HTMLElement) {
    target.addEventListener('blur', releaseLostKey)
    window.addEventListener('keyup', keyUp, true)
  }
  return () => {
    window.removeEventListener('blur', releaseLostKey)
    if (key !== null && target instanceof HTMLElement) {
      target.removeEventListener('blur', releaseLostKey)
      window.removeEventListener('keyup', keyUp, true)
    }
  }
}
