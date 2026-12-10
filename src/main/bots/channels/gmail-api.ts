import { z } from 'zod'
import { getMainHttpClient } from '../../network/http-client'

export type GmailFetch = (url: string, init?: RequestInit) => Promise<Response>

export const defaultGmailFetch: GmailFetch = (url, init) => getMainHttpClient().fetch(url, init)

export class GmailRequestError extends Error {
  constructor(readonly status: number) {
    super(`Gmail API request failed (HTTP ${status}).`)
    this.name = 'GmailRequestError'
  }
}

export const gmailId = z.string().regex(/^[a-zA-Z0-9_-]+$/)
export const historyId = z.string().regex(/^\d{1,20}$/)
export const messageRef = z.object({ id: gmailId, threadId: gmailId })
export type GmailMessageRef = z.infer<typeof messageRef>

export async function gmailFetch(
  fetch: GmailFetch,
  url: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  const timeout = AbortSignal.timeout(15_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  if (requestSignal.aborted) {
    throw new Error('Gmail request was canceled.')
  }
  try {
    return await fetch(url, {
      ...init,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: requestSignal
    })
  } catch {
    throw new Error('Could not reach Google for Gmail.')
  }
}

export async function readGmailJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new Error('Google returned an invalid Gmail response.')
  }
  return parsed.data
}

type GmailRequest = { query?: URLSearchParams; body?: object; signal?: AbortSignal | undefined }

export async function gmailRequest<T>(
  fetch: GmailFetch,
  accessToken: string,
  path: string,
  schema: z.ZodType<T>,
  { query, body, signal }: GmailRequest = {}
): Promise<T> {
  const response = await gmailFetch(
    fetch,
    `https://gmail.googleapis.com/gmail/v1/users/me/${path}${query ? `?${query}` : ''}`,
    {
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
    },
    signal
  )
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new GmailRequestError(response.status)
  }
  return readGmailJson(response, schema)
}

export async function gmailFind<T>(request: () => Promise<T>): Promise<T | null> {
  try {
    return await request()
  } catch (error) {
    if (error instanceof GmailRequestError && error.status === 404) {
      return null
    }
    throw error
  }
}
