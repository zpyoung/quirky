import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

type RequestDetails = Electron.OnBeforeRequestListenerDetails
type RequestCallback = (response: Electron.CallbackResponse) => void
type RequestBlock = (details: RequestDetails) => boolean
type RequestDecision = Electron.CallbackResponse | Promise<Electron.CallbackResponse>
type AllowedRequestResponse = (details: RequestDetails) => RequestDecision | undefined

function answerWhenProxyReady(
  session: Session,
  details: RequestDetails,
  callback: RequestCallback,
  shouldBlock: RequestBlock | undefined,
  onAllowed: AllowedRequestResponse | undefined
): void {
  const readiness = getProxySessionApplicationReadiness(session)
  if (readiness === true) {
    let response: RequestDecision
    try {
      response = shouldBlock?.(details) ? { cancel: true } : (onAllowed?.(details) ?? {})
    } catch {
      // A rule decision that did not finish cannot authorize sending this request.
      response = { cancel: true }
    }
    if (response instanceof Promise) {
      void response.then(
        (result) => {
          if (result.cancel) {
            callback(result)
          } else {
            answerWhenProxyReady(session, details, callback, shouldBlock, () => result)
          }
        },
        () => callback({ cancel: true })
      )
    } else {
      callback(response)
    }
  } else if (readiness === false) {
    callback({ cancel: true })
  } else {
    // Another proxy transition can start between settling the wait and forwarding the request.
    void readiness.then((ready) => {
      if (ready) {
        answerWhenProxyReady(session, details, callback, shouldBlock, onAllowed)
      } else {
        callback({ cancel: true })
      }
    })
  }
}

export function installElectronProxyRequestGuard(
  session: Session,
  shouldBlock?: RequestBlock,
  onRequest?: (details: RequestDetails) => void,
  onAllowed?: AllowedRequestResponse
): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    try {
      onRequest?.(details)
    } catch {
      // A failed observer must not bypass the proxy or certificate check.
    }
    answerWhenProxyReady(session, details, callback, shouldBlock, onAllowed)
  })
}
