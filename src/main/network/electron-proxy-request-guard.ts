import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

type RequestDetails = Electron.OnBeforeRequestListenerDetails
type RequestCallback = (response: Electron.CallbackResponse) => void
type RequestBlock = (details: RequestDetails) => boolean

function answerWhenProxyReady(
  session: Session,
  details: RequestDetails,
  callback: RequestCallback,
  shouldBlock: RequestBlock | undefined
): void {
  const readiness = getProxySessionApplicationReadiness(session)
  if (readiness === true) {
    callback(shouldBlock?.(details) ? { cancel: true } : {})
  } else if (readiness === false) {
    callback({ cancel: true })
  } else {
    // Another proxy transition can start between settling the wait and forwarding the request.
    void readiness.then((ready) => {
      if (ready) {
        answerWhenProxyReady(session, details, callback, shouldBlock)
      } else {
        callback({ cancel: true })
      }
    })
  }
}

export function installElectronProxyRequestGuard(
  session: Session,
  shouldBlock?: RequestBlock,
  onRequest?: (details: RequestDetails) => void
): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    onRequest?.(details)
    answerWhenProxyReady(session, details, callback, shouldBlock)
  })
}
