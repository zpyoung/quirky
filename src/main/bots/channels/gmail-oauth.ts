import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { z } from 'zod'
import {
  defaultGmailFetch,
  gmailFetch,
  gmailRequest,
  historyId,
  readGmailJson,
  type GmailFetch
} from './gmail-api'
import { bareMailbox } from './gmail-message'

const LOOPBACK = '127.0.0.1'
const CALLBACK = '/oauth/gmail'
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose'
]

const installedClient = z.object({
  installed: z.object({
    client_id: z
      .string()
      .max(256)
      .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/),
    client_secret: z.string().min(1).max(512)
  }),
  web: z.never().optional(),
  type: z.never().optional()
})

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional()
})

export const gmailProfileResponse = z.object({ emailAddress: z.string(), historyId })

export type GmailCredentials = Readonly<{
  clientId: string
  clientSecret: string
  refreshToken: string
  accountEmail: string
}>

export type GmailProfile = { email: string; historyId: string }

type ConnectOptions = {
  openExternal: (url: string) => Promise<void>
  fetch?: GmailFetch
  signal?: AbortSignal
}

type Callback = { code: string; redirectUri: string }

export async function connectGmail(
  clientJson: string,
  { openExternal, fetch = defaultGmailFetch, signal }: ConnectOptions
): Promise<{ credentials: GmailCredentials; profile: GmailProfile }> {
  const client = parseClient(clientJson)
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const { code, redirectUri } = await waitForCode(state, signal, (redirect) => {
    const query = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'select_account consent'
    })
    return openExternal(`${AUTHORIZE_URL}?${query}`)
  })
  const token = await exchangeToken(
    fetch,
    client,
    { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri },
    signal
  )
  if (!token.refresh_token) {
    throw new Error('Google did not grant offline Gmail access. Connect again and grant access.')
  }
  const profile = await gmailProfile(fetch, token.access_token, signal)
  return {
    credentials: { ...client, refreshToken: token.refresh_token, accountEmail: profile.email },
    profile
  }
}

function parseClient(json: string): Pick<GmailCredentials, 'clientId' | 'clientSecret'> {
  let data: unknown
  try {
    if (json.length <= 32_768) {
      data = JSON.parse(json)
    }
  } catch {
    // Parse errors can quote file contents.
  }
  const result = installedClient.safeParse(data)
  if (!result.success) {
    throw new Error('Choose a Google OAuth client JSON file for a Desktop app.')
  }
  return {
    clientId: result.data.installed.client_id,
    clientSecret: result.data.installed.client_secret
  }
}

async function waitForCode(
  state: string,
  signal: AbortSignal | undefined,
  open: (redirectUri: string) => Promise<void>
): Promise<Callback> {
  let redirect: URL | undefined
  let consumed = false
  const server = createServer()
  const deadline = AbortSignal.timeout(5 * 60_000)
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline
  if (cancel.aborted) {
    throw new Error('Gmail sign-in was canceled or timed out.')
  }
  const { promise, resolve, reject } = Promise.withResolvers<Callback>()
  const abort = (): void => reject(new Error('Gmail sign-in was canceled or timed out.'))
  cancel.addEventListener('abort', abort, { once: true })
  try {
    server.on('request', (request, response) => {
      const url = request.url && redirect ? URL.parse(request.url, redirect) : null
      const states = url?.searchParams.getAll('state')
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Referrer-Policy', 'no-referrer')
      response.setHeader('Connection', 'close')
      if (
        consumed ||
        cancel.aborted ||
        !redirect ||
        !url ||
        request.method !== 'GET' ||
        request.headers.host !== redirect.host ||
        url.origin !== redirect.origin ||
        url.pathname !== CALLBACK ||
        states?.length !== 1 ||
        states[0] !== state
      ) {
        response.writeHead(404).end('No Gmail sign-in is waiting for this address.')
        return
      }
      const codes = url.searchParams.getAll('code')
      const refused = url.searchParams.has('error')
      if (!refused && (codes.length !== 1 || !codes[0])) {
        response.writeHead(400).end('This Google response is missing a sign-in code.')
        return
      }
      consumed = true
      const redirectUri = redirect.href
      if (refused) {
        response.writeHead(400).end('Google did not grant Gmail access.', () => {
          reject(new Error('Google did not grant Gmail access.'))
        })
      } else {
        response.end('Return to Quirky to finish connecting Gmail.', () => {
          resolve({ code: codes[0], redirectUri })
        })
      }
    })
    server.on('error', () => reject(new Error('Could not open a local Gmail sign-in port.')))
    server.listen(0, LOOPBACK, () => {
      const address = server.address()
      if (!address || typeof address === 'string' || cancel.aborted) {
        reject(new Error('Could not open a local Gmail sign-in port.'))
        return
      }
      const localUrl = `http://${LOOPBACK}:${address.port}${CALLBACK}`
      redirect = new URL(localUrl)
      void Promise.resolve()
        .then(() => open(localUrl))
        .catch(() => {
          reject(new Error('Could not open the browser for Gmail sign-in.'))
        })
    })
    return await promise
  } finally {
    cancel.removeEventListener('abort', abort)
    server.close()
    server.closeAllConnections()
  }
}

export async function gmailProfile(
  fetch: GmailFetch,
  accessToken: string,
  signal?: AbortSignal
): Promise<GmailProfile> {
  const profile = await gmailRequest(fetch, accessToken, 'profile', gmailProfileResponse, {
    signal
  })
  const email = bareMailbox(profile.emailAddress)
  if (!email) {
    throw new Error('Google returned an invalid Gmail account address.')
  }
  return { email, historyId: profile.historyId }
}

export async function refreshGmailToken(fetch: GmailFetch, credentials: GmailCredentials) {
  return exchangeToken(fetch, credentials, {
    grant_type: 'refresh_token',
    refresh_token: credentials.refreshToken
  })
}

export async function revokeGmailToken(fetch: GmailFetch, refreshToken: string): Promise<void> {
  const response = await gmailFetch(fetch, REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken })
  })
  if (response.ok) {
    await response.body?.cancel().catch(() => {})
    return
  }
  if (response.status === 400) {
    const result = await response.json().catch(() => null)
    if (z.object({ error: z.literal('invalid_token') }).safeParse(result).success) {
      return
    }
  } else {
    await response.body?.cancel().catch(() => {})
  }
  throw new Error(`Google could not revoke Gmail access (HTTP ${response.status}). Try again.`)
}

async function exchangeToken(
  fetch: GmailFetch,
  client: Pick<GmailCredentials, 'clientId' | 'clientSecret'>,
  grant: Record<string, string>,
  signal?: AbortSignal
): Promise<z.infer<typeof tokenResponse>> {
  const response = await gmailFetch(
    fetch,
    TOKEN_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        ...grant
      })
    },
    signal
  )
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Google did not authorize Gmail access (HTTP ${response.status}).`)
  }
  const token = await readGmailJson(response, tokenResponse)
  if (token.scope !== undefined || grant.grant_type === 'authorization_code') {
    const granted = token.scope?.split(/\s+/) ?? []
    if (!SCOPES.every((scope) => granted.includes(scope))) {
      throw new Error('Grant both read and compose access to connect Gmail.')
    }
  }
  return token
}
