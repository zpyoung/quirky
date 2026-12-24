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

/** Keeps the last accepted view of each build and asks only for what changed since. */
export class Board {
  private readonly views = new Map<string, ResourceView>()

  async show(ctx: Context, raw: unknown) {
    const input = fields(raw)
    const projectKey = text(input.projectKey)
    const resource = targetFrom(input)
    const { provider, type, key } = resource
    const id = JSON.stringify([projectKey, provider, type, key])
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
      const next = applyResourceFrame(view, opened.frame, {
        resource: { provider, type, key, projectKey },
        schemas: SCHEMAS
      })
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
}
