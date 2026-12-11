import { getMainHttpClient } from '../network/http-client'
import { readFetchResponseJsonWithinLimit } from '../../shared/fetch-response-body'
import type { AntigravityCredentialIdentity } from './native-credential-codec'

const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'

/** The owning host asks Google to name a rewritten login, never matches an account by email. */
export async function lookupRewrittenAntigravityLogin(
  token: string
): Promise<AntigravityCredentialIdentity | null> {
  try {
    const response = await getMainHttpClient().fetch(GOOGLE_USERINFO_URL, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3_000)
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const body = await readFetchResponseJsonWithinLimit<unknown>(response, 8 * 1024)
    if (
      !body ||
      typeof body !== 'object' ||
      !('sub' in body) ||
      typeof body.sub !== 'string' ||
      !body.sub.trim() ||
      body.sub.length > 256
    ) {
      return null
    }
    return {
      issuer: 'https://accounts.google.com',
      subject: body.sub,
      email:
        'email_verified' in body &&
        body.email_verified === true &&
        'email' in body &&
        typeof body.email === 'string' &&
        body.email.trim()
          ? body.email
          : null
    }
  } catch {
    return null
  }
}
