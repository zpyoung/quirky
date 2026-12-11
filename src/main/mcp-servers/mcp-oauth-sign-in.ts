import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import { createMcpOAuthExchange, oauthEndpoint } from './mcp-oauth-grant'
import { clearMcpOAuthGrant, loadMcpOAuthTarget, saveMcpOAuthGrant } from './mcp-host-oauth-store'
import type { McpOAuthAttemptStatus } from '../../shared/mcp-servers/mcp-servers'

const ATTEMPT_TTL_MS = 5 * 60_000
const MAX_ATTEMPTS = 8
const CALLBACK_PATH = '/quirky/mcp/oauth'

type Attempt = {
  owner: string
  serverId: string
  callback: URL
  state: string
  status: McpOAuthAttemptStatus
  abort: AbortController
  finish: (code: string) => Promise<void>
  closeListener: () => void
}

const attempts = new Map<string, Attempt>()
const signInFailed = () =>
  new McpServersError(
    'mcp_server_invalid',
    'Could not sign in to this MCP server. Check its URL, issuer, and provider settings.'
  )

function attemptFor(owner: string, id: string): Attempt {
  const attempt = attempts.get(id)
  if (!attempt || owner !== attempt.owner) {
    throw new McpServersError(
      'mcp_server_gone',
      'This sign-in is no longer active for this device.'
    )
  }
  return attempt
}

async function acceptRedirect(attempt: Attempt, url: URL): Promise<McpOAuthAttemptStatus> {
  if (attempt.status !== 'waiting' || attempt.abort.signal.aborted) {
    return attempt.status
  }
  if (
    url.origin !== attempt.callback.origin ||
    url.pathname !== CALLBACK_PATH ||
    url.hash ||
    url.username ||
    url.password ||
    url.searchParams.getAll('state').length !== 1 ||
    url.searchParams.get('state') !== attempt.state
  ) {
    throw signInFailed()
  }
  const [code] = url.searchParams.getAll('code')
  if (
    !code ||
    url.searchParams.getAll('code').length !== 1 ||
    code.length > 8192 ||
    url.searchParams.has('error')
  ) {
    attempt.status = 'failed'
    attempt.closeListener()
    return attempt.status
  }
  attempt.status = 'finishing'
  try {
    await attempt.finish(code)
    if (!attempt.abort.signal.aborted) {
      attempt.status = 'signed-in'
    }
  } catch {
    if (!attempt.abort.signal.aborted) {
      attempt.status = 'failed'
    }
  } finally {
    attempt.closeListener()
  }
  return attempt.status
}

function hasPendingSignIn(owner: string, serverId: string): boolean {
  for (const attempt of attempts.values()) {
    if (
      attempt.owner === owner &&
      attempt.serverId === serverId &&
      (attempt.status === 'waiting' || attempt.status === 'finishing')
    ) {
      return true
    }
  }
  return false
}

export async function startMcpOAuthSignIn(
  owner: string,
  serverId: string,
  issuer: string | undefined,
  onSignedIn: () => void
) {
  if (attempts.size >= MAX_ATTEMPTS || hasPendingSignIn(owner, serverId)) {
    throw new McpServersError(
      'mcp_server_stale',
      'Finish or cancel an existing MCP sign-in before starting another.'
    )
  }
  const target = await loadMcpOAuthTarget(serverId)
  const url = oauthEndpoint(target.url)
  const issuerOrigin = issuer ? oauthEndpoint(issuer).origin : url.origin
  const state = randomBytes(32).toString('base64url')
  const id = randomUUID()
  const abort = new AbortController()
  const listener = createServer((request, response) => {
    const attempt = attempts.get(id)
    if (!attempt || request.method !== 'GET' || request.headers.host !== attempt.callback.host) {
      response.writeHead(404).end()
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    response.setHeader('Content-Type', 'text/plain; charset=utf-8')
    response.setHeader('Referrer-Policy', 'no-referrer')
    let callback: URL
    try {
      callback = new URL(request.url ?? '', attempt.callback)
    } catch {
      response.writeHead(400).end('Invalid sign-in response.')
      return
    }
    void acceptRedirect(attempt, callback).then(
      (status) => {
        response
          .writeHead(status === 'signed-in' ? 200 : 400)
          .end(
            status === 'signed-in'
              ? 'Signed in. Return to Quirky.'
              : 'Sign-in did not complete. Return to Quirky.'
          )
      },
      () => response.writeHead(400).end('Invalid sign-in response.')
    )
  })
  const closed = () => {
    listener.close()
  }
  const listening = once(listener, 'listening')
  listener.listen(0, '127.0.0.1')
  try {
    await listening
    listener.on('error', () => listener.close())
    listener.unref()
    const address = listener.address()
    if (
      !address ||
      typeof address === 'string' ||
      attempts.size >= MAX_ATTEMPTS ||
      hasPendingSignIn(owner, serverId)
    ) {
      throw signInFailed()
    }
    const callback = new URL(`http://127.0.0.1:${address.port}${CALLBACK_PATH}`)
    const exchange = createMcpOAuthExchange({
      url,
      issuerOrigin,
      callback: callback.href,
      state,
      signal: abort.signal
    })
    const attempt: Attempt = {
      owner,
      serverId,
      callback,
      state,
      abort,
      status: 'waiting',
      closeListener: closed,
      finish: async (code) => {
        const grant = await exchange.finish(code)
        abort.signal.throwIfAborted()
        await saveMcpOAuthGrant(target, grant, abort.signal)
        onSignedIn()
      }
    }
    attempts.set(id, attempt)
    const expires = setTimeout(() => {
      attempt.status = 'cancelled'
      abort.abort()
      closed()
      attempts.delete(id)
    }, ATTEMPT_TTL_MS)
    expires.unref()
    try {
      const authorizationUrl = await exchange.begin()
      return { attemptId: id, authorizationUrl }
    } catch {
      clearTimeout(expires)
      attempts.delete(id)
      throw signInFailed()
    }
  } catch {
    closed()
    throw signInFailed()
  }
}

export function mcpOAuthSignInStatus(owner: string, id: string): McpOAuthAttemptStatus {
  return attemptFor(owner, id).status
}

export async function finishMcpOAuthSignIn(
  owner: string,
  id: string,
  redirect: string
): Promise<McpOAuthAttemptStatus> {
  const attempt = attemptFor(owner, id)
  let url: URL
  try {
    url = new URL(redirect)
  } catch {
    throw signInFailed()
  }
  return acceptRedirect(attempt, url)
}

export function cancelMcpOAuthSignIn(owner: string, id: string): void {
  const attempt = attemptFor(owner, id)
  attempt.status = 'cancelled'
  attempt.abort.abort()
  attempt.closeListener()
  attempts.delete(id)
}

export async function signOutMcpOAuth(serverId: string): Promise<void> {
  for (const [id, attempt] of attempts) {
    if (attempt.serverId === serverId) {
      cancelMcpOAuthSignIn(attempt.owner, id)
    }
  }
  await clearMcpOAuthGrant(serverId)
}
