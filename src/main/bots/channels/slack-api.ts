const SLACK_API = 'https://slack.com/api/'
const REQUEST_TIMEOUT_MS = 15_000

export type SlackMethod =
  | 'auth.test'
  | 'conversations.history'
  | 'conversations.replies'
  | 'conversations.open'
  | 'chat.postMessage'

const KNOWN_ERRORS: Record<string, true> = {
  account_inactive: true,
  cannot_dm_user: true,
  channel_not_found: true,
  invalid_auth: true,
  invalid_cursor: true,
  is_archived: true,
  missing_scope: true,
  no_permission: true,
  not_allowed_token_type: true,
  not_in_channel: true,
  ratelimited: true,
  restricted_action: true,
  thread_not_found: true,
  token_revoked: true,
  user_not_found: true
}

export class SlackApiError extends Error {
  constructor(
    readonly method: SlackMethod,
    readonly code: string,
    readonly retryAfterMs?: number
  ) {
    super(`Slack ${method}: ${code}`)
    this.name = 'SlackApiError'
  }
}

export function slackRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function slackUserId(value: unknown): value is string {
  return typeof value === 'string' && /^[UW][A-Z0-9]+$/.test(value)
}

export function slackChannelId(value: unknown): value is string {
  return typeof value === 'string' && /^[CG][A-Z0-9]+$/.test(value)
}

function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after')
  if (value && /^\d+$/.test(value)) {
    const ms = Number(value) * 1000
    return Number.isSafeInteger(ms) ? ms : undefined
  }
  return undefined
}

type RequestOptions =
  | { query: Record<string, string>; body?: never }
  | { query?: never; body?: Record<string, unknown> }

export async function slackRequest(
  fetcher: typeof fetch,
  method: SlackMethod,
  token: string,
  options: RequestOptions,
  signal?: AbortSignal
): Promise<{ data: Record<string, unknown>; headers: Headers }> {
  signal?.throwIfAborted()
  const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  const url = new URL(method, SLACK_API)
  if (options.query) {
    url.search = new URLSearchParams(options.query).toString()
  }
  let response: Response
  try {
    response = await fetcher(url, {
      method: options.query ? 'GET' : 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body && { 'Content-Type': 'application/json; charset=utf-8' })
      },
      body: options.body && JSON.stringify(options.body),
      signal: requestSignal
    })
  } catch {
    signal?.throwIfAborted()
    throw new SlackApiError(method, deadline.aborted ? 'timeout' : 'network_error')
  }
  if (response.status === 429) {
    throw new SlackApiError(method, 'ratelimited', retryAfterMs(response.headers))
  }
  if (!response.ok) {
    throw new SlackApiError(method, `http_${response.status}`)
  }
  let data: unknown
  try {
    data = await response.json()
  } catch {
    signal?.throwIfAborted()
    throw new SlackApiError(method, deadline.aborted ? 'timeout' : 'invalid_response')
  }
  if (!slackRecord(data) || typeof data.ok !== 'boolean') {
    throw new SlackApiError(method, 'invalid_response')
  }
  if (!data.ok) {
    const code =
      typeof data.error === 'string' && Object.hasOwn(KNOWN_ERRORS, data.error)
        ? data.error
        : 'api_error'
    throw new SlackApiError(
      method,
      code,
      code === 'ratelimited' ? retryAfterMs(response.headers) : undefined
    )
  }
  return { data, headers: response.headers }
}
