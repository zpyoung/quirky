import type { App } from 'electron'

/**
 * Declines client-certificate prompts for requests with no WebContents (main-process `net`,
 * utility processes). Electron 44+ raises these with a null WebContents, and the default
 * presents the first matching certificate in the user's store without asking.
 */
export function declineBackgroundClientCertificates(app: App): void {
  app.on('select-client-certificate', (event, webContents, _url, _certificates, callback) => {
    if (webContents !== null) {
      return
    }
    event.preventDefault()
    callback()
  })
}
