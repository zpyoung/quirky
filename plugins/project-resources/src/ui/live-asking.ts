import {
  applyResourceFrame,
  type ResourceAddress,
  type ResourceLocator,
  type ResourceView
} from '@quirky/plugin-sdk/live-resources'
import { invoke } from '@quirky/plugin-sdk/panel'
import type { ResourceFollowPort } from '@quirky/plugin-sdk/resource-follower'
import type { ResourceViewReading } from '@quirky/plugin-sdk/resource-views'
import { LIVE_SCHEMAS } from '../live-binding'

/** What a pin shows without following anything. Only `once` has something to show. */
export type Reading<V> =
  | { phase: 'once'; reason: null; view: V; checkedAt: number; shownFor: number }
  | { phase: 'unavailable'; reason: string; view: null }
  | { phase: 'failed' | 'expired'; reason: null; view: null }

type Fields = Readonly<Record<string, unknown>>
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? { ...value } : {}

async function ask(command: string, input: object): Promise<Fields> {
  const { ok, value, code } = fields(await invoke(command, input))
  if (ok !== true) {
    throw new Error(typeof code === 'string' ? code : 'unanswered')
  }
  return fields(value)
}

export const followPort: ResourceFollowPort = {
  follow: (request) => ask('live.follow', request),
  unfollow: (held) => ask('live.release', held)
}

const FAILED = { phase: 'failed', reason: null, view: null } as const
const unavailable = (reason: string) => ({ phase: 'unavailable', reason, view: null }) as const

/** A refusal takes everything away. Any other failure says nothing about the source. */
function failureOf(error: unknown) {
  const message = String(error)
  if (message.includes('scope_denied')) {
    return unavailable('revoked')
  }
  return message.includes('not_found') ? unavailable('missing') : FAILED
}

/** `at` and `expiresAt` are both the host's, because this device's clock can be wrong. */
const readNow = <V>(view: V, at: unknown, expiresAt: unknown): Reading<V> => ({
  phase: 'once',
  reason: null,
  view,
  checkedAt: Date.now(),
  shownFor: Number(expiresAt) - Number(at)
})

/** Reads a live resource one time, for when it can't be followed. */
export async function readResource(
  projectKey: string,
  resource: ResourceLocator | ResourceAddress
): Promise<Reading<ResourceView>> {
  try {
    const { status, reason, frame, at } = await ask('live.read', { projectKey, resource })
    if (status !== 'open') {
      return unavailable(String(reason))
    }
    const result = applyResourceFrame(null, frame, {
      resource: { ...resource, projectKey },
      schemas: LIVE_SCHEMAS
    })
    return result.status === 'updated'
      ? readNow(result.view, at, result.view.expiresAt)
      : unavailable(result.reason)
  } catch (error) {
    return failureOf(error)
  }
}

function isReading(view: Fields): view is ResourceViewReading {
  return view.status === 'open' && Array.isArray(view.sources) && view.isSample === false
}

/** Opens the last approved revision of a saved view. */
export async function openView(
  projectKey: string,
  id: string
): Promise<Reading<ResourceViewReading>> {
  try {
    const { at, expiresAt, ...view } = await ask('live.view', { projectKey, id })
    if (!isReading(view)) {
      return view.reason === 'missing' ? unavailable('view_missing') : FAILED
    }
    return view.definition.version === 1
      ? readNow(view, at, expiresAt)
      : unavailable('unsupported_version')
  } catch (error) {
    return failureOf(error)
  }
}
