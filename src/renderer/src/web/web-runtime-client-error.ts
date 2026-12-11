import { translate } from '@/i18n/i18n'

export type WebRuntimeAuthFailureReason =
  | 'unauthorized'
  | 'device-revoked'
  | 'device-downgraded'
  | 'insecure-origin'
  | 'e2ee-v2-required'

export class WebRuntimeClientError extends Error {
  constructor(
    message: string,
    readonly code: 'unauthorized',
    readonly reason: WebRuntimeAuthFailureReason = 'unauthorized'
  ) {
    super(message)
    this.name = 'WebRuntimeClientError'
  }
}

// Why one code: every reason leaves this browser unable to connect until the user acts.
export function createWebRuntimeUnauthorizedError(
  reason: WebRuntimeAuthFailureReason = 'unauthorized'
): WebRuntimeClientError {
  return new WebRuntimeClientError(webRuntimeAuthFailureMessage(reason), 'unauthorized', reason)
}

function webRuntimeAuthFailureMessage(reason: WebRuntimeAuthFailureReason): string {
  switch (reason) {
    case 'insecure-origin':
      return translate(
        'auto.web.runtimeAuth.insecureOrigin',
        'Quirky refused to pair from this page: it is plain http on another machine, so anyone on the network path could replace it and take the pairing code. Open the web client over https, at localhost on this computer, or through an SSH tunnel. To allow it anyway, the server operator can restart Quirky with QUIRKY_ALLOW_INSECURE_WEB_PAIRING=1.'
      )
    case 'device-downgraded':
      return translate(
        'auto.web.runtimeAuth.deviceDowngraded',
        'This Quirky server no longer supports this browser’s sign-in key (it may have been downgraded). Update the server, or pair this browser again.'
      )
    case 'e2ee-v2-required':
      return translate(
        'auto.web.runtimeAuth.e2eeV2Required',
        'This server requires end-to-end encryption v2. Reload this page to get the latest Quirky web client, then try again in an up-to-date browser. If it still fails, ask the server operator to update Quirky.'
      )
    case 'device-revoked':
      return translate(
        'auto.web.runtimeAuth.unauthorized',
        'Unauthorized. Pair this web client again.'
      )
    // Why: a pairing link that expired, was replaced or was already used (single use) lands here too.
    case 'unauthorized':
      return translate(
        'auto.web.runtimeAuth.unauthorizedLinkUsedOrExpired',
        'Unauthorized. This pairing link may have expired or already been used. Create a new pairing link in Quirky and open it.'
      )
  }
}

export function isWebRuntimeUnauthorizedError(
  error: unknown
): error is Error & { code: 'unauthorized' } {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as { code?: unknown }).code === 'unauthorized'
  )
}
