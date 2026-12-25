import type { Context, ResourceAddress, ResourceLocator, ResourceView } from '@quirky/plugin-sdk'
import {
  applyResourceFrame,
  readResourceAddress,
  resourceViewState
} from '@quirky/plugin-sdk/live-resources'
import { fields, text } from './command-input.ts'

const SCHEMAS = [1, 2]

function targetFrom(input: Record<string, unknown>): ResourceLocator | ResourceAddress {
  if (input.address === undefined) {
    return { provider: 'lab.build-source', type: 'build', key: text(input.key) }
  }
  const saved = readResourceAddress(input.address)
  if (!saved.ok) {
    throw new Error(saved.reason)
  }
  return saved.address
}

function shown(view: ResourceView) {
  const { address, cursor, records } = view
  return {
    status: 'shown',
    state: resourceViewState(view, Date.now()),
    address,
    revision: cursor.revision,
    steps: Object.fromEntries(records)
  }
}

/** A subscription belongs to the caller that opened it, and so does the view it fills. */
function followedBy({ invocation }: Context, id: string): string {
  return JSON.stringify([invocation?.kind, invocation?.subject, id])
}

type Followed = { subscription: string | null; view: ResourceView | null }

/** Keeps the last accepted view of each build and asks only for what changed since. */
export class Board {
  private readonly views = new Map<string, ResourceView>()
  private readonly followed = new Map<string, Followed>()

  async show(ctx: Context, raw: unknown) {
    const { projectKey, resource, id, expected } = this.target(raw)
    const held = this.views.get(id)
    // Put back only once the host agrees again, so a lost grant leaves nothing to show.
    this.views.delete(id)
    for (const view of held ? [held, null] : [null]) {
      const opened = await ctx.liveResources.open({
        projectKey,
        resource,
        ...(view ? { since: view.cursor } : {})
      })
      if (opened.status !== 'open') {
        return opened
      }
      const next = applyResourceFrame(view, opened.frame, expected)
      if (next.status === 'updated') {
        this.views.set(id, next.view)
        return shown(next.view)
      }
      // The key names something else now, so opening it again would show the wrong build.
      if (next.status === 'refused' && next.reason === 'replaced') {
        return { status: 'unavailable', reason: 'replaced' }
      }
    }
    return { status: 'unavailable', reason: 'unreadable_frame' }
  }

  /** One turn of a live view. A panel calls it again after each answer, and `stop` once hidden. */
  async follow(ctx: Context, raw: unknown): Promise<object> {
    const { projectKey, resource, expected, ...target } = this.target(raw)
    const id = followedBy(ctx, target.id)
    const held: Followed = this.followed.get(id) ?? { subscription: null, view: null }
    const { view } = held
    // Put back only once the host agrees again, so a lost grant leaves nothing to show.
    held.view = null
    this.followed.set(id, held)
    if (!held.subscription) {
      const opened = await ctx.liveResources.subscribe({
        projectKey,
        resource,
        ...(view ? { since: view.cursor } : {})
      })
      if (opened.status !== 'subscribed') {
        this.followed.delete(id)
        return opened
      }
      held.subscription = opened.subscription
    }
    const { subscription } = held
    const answer = await ctx.liveResources
      .next({ projectKey, subscription })
      .catch((error: unknown) => {
        // The next turn has no view for a change to continue, so it needs a new subscription.
        if (this.followed.get(id) === held) {
          this.followed.delete(id)
        }
        throw error
      })
    // `stop` may have run while this waited, or before it had a subscription to release.
    if (this.followed.get(id) !== held) {
      await ctx.liveResources.release({ projectKey, subscription })
      return { status: 'stopped' }
    }
    held.view = view
    if (answer.status === 'ended') {
      held.subscription = null
      // Access may be gone by now, so the held view waits for a new subscription.
      return this.follow(ctx, raw)
    }
    if (answer.status === 'frame') {
      const next = applyResourceFrame(view, answer.frame, expected)
      if (next.status === 'updated') {
        held.view = next.view
      } else {
        this.followed.delete(id)
        await ctx.liveResources.release({ projectKey, subscription })
        return { status: 'unavailable', reason: next.reason }
      }
    }
    return held.view ? shown(held.view) : { status: 'waiting' }
  }

  async stop(ctx: Context, raw: unknown) {
    const { projectKey, ...target } = this.target(raw)
    const id = followedBy(ctx, target.id)
    const subscription = this.followed.get(id)?.subscription
    this.followed.delete(id)
    if (subscription) {
      await ctx.liveResources.release({ projectKey, subscription })
    }
    return { status: 'stopped' }
  }

  private target(raw: unknown) {
    const input = fields(raw)
    const projectKey = text(input.projectKey)
    const resource = targetFrom(input)
    const { provider, type, key } = resource
    return {
      projectKey,
      resource,
      id: JSON.stringify([projectKey, provider, type, key]),
      expected: { resource: { provider, type, key, projectKey }, schemas: SCHEMAS }
    }
  }
}
