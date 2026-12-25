import { vi } from 'vitest'
import {
  applyResourceFrame,
  type ResourceCursor,
  type ResourceFrame,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import { BUILD, OWNER, PROJECT, type LiveResourceReader } from './live-resource-host.test-fixture'

/** Keeps a view the way the SDK tells readers to. A frame that a reader would refuse throws. */
export function frameReader(projectKey = PROJECT, schemas = [1, 2], held?: ResourceView) {
  const frames: ResourceFrame[] = []
  let view: ResourceView | null = held ?? null
  return {
    frames,
    view: () => view,
    build: () => view?.records.get('summary') ?? null,
    apply(frame: ResourceFrame): string {
      frames.push(frame)
      const resource = { ...BUILD, projectKey }
      const result = applyResourceFrame(view, frame, { resource, schemas })
      if (result.status === 'refused') {
        throw new Error(result.reason)
      }
      view = result.status === 'updated' ? result.view : null
      return result.status === 'closed' ? `closed:${result.reason}` : frame.kind
    }
  }
}

type FollowOptions = {
  caller?: typeof OWNER
  projectKey?: string
  schemas?: number[]
  since?: ResourceCursor
  held?: ResourceView
}

/** Follows the fixture's build through a worker's own calls. Needs fake timers. */
export async function follow(reader: LiveResourceReader, options: FollowOptions = {}) {
  const { caller = OWNER, projectKey = PROJECT, schemas, held, since = held?.cursor } = options
  const call = (method: string, input: object) =>
    reader.call(`liveResources.${method}`, { projectKey, ...input }, caller)
  const opened = liveResourceSubscribeResult.parse(
    await call('subscribe', { resource: BUILD, ...(since ? { since } : {}) })
  )
  if (opened.status !== 'subscribed') {
    throw new Error(opened.reason)
  }
  const { subscription } = opened
  const received = frameReader(projectKey, schemas, held)
  return {
    ...received,
    subscription,
    release: () => call('release', { subscription }),
    /** What the next call brings: a kind of frame, `closed:<reason>`, `waiting` or `ended`. */
    async next(waitMs = 1_000): Promise<string> {
      const [settled] = await Promise.allSettled([
        call('next', { subscription, waitMs }),
        vi.advanceTimersByTimeAsync(waitMs)
      ])
      if (settled.status === 'rejected') {
        throw settled.reason
      }
      const answer = liveResourceNextResult.parse(settled.value)
      return answer.status === 'frame' ? received.apply(answer.frame) : answer.status
    }
  }
}
