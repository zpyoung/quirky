export function observeBrowserClientPageBootstrap(
  webview: Electron.WebviewTag,
  isAttaching: () => boolean,
  ready: () => void,
  restoreHistory?: true
): () => void {
  if (restoreHistory) {
    // did-attach can precede Electron publishing the guest id; no bootstrap load will follow.
    let timer: ReturnType<typeof setInterval> | undefined
    const onAttached = (): void => {
      webview.removeEventListener('did-attach', onAttached)
      timer = setInterval(() => {
        if (isAttaching()) {
          ready()
        }
      }, 16)
    }
    webview.addEventListener('did-attach', onAttached)
    return () => {
      clearInterval(timer)
      webview.removeEventListener('did-attach', onAttached)
    }
  }
  let finished = false
  const onFinished = (): void => {
    finished = true
  }
  const onStopped = (): void => {
    if (finished && isAttaching()) {
      ready()
    }
  }
  webview.addEventListener('did-finish-load', onFinished)
  webview.addEventListener('did-stop-loading', onStopped)
  return () => {
    webview.removeEventListener('did-finish-load', onFinished)
    webview.removeEventListener('did-stop-loading', onStopped)
  }
}
