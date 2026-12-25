import type { Context } from '@quirky/plugin-sdk'

export const VIEW_RECORD = 'view'

/**
 * Says whether a saved view can still be named, for a plugin that keeps a reference to it. The
 * content stays with the host, which checks both plugins' access on every open.
 */
export async function resolveViewReference(
  ctx: Pick<Context, 'invocation'> & {
    requests: Pick<Context['requests'], 'verify'>
    resourceViews: Pick<Context['resourceViews'], 'list'>
  },
  input: unknown
) {
  const caller = ctx.invocation
  const [projectKey] = caller?.projectKeys ?? []
  if (caller?.kind !== 'plugin' || !caller.authority || !projectKey) {
    throw new Error('scope_denied')
  }
  const isVerified = await ctx.requests.verify({
    consumer: caller.subject,
    projectKey,
    name: 'captures.resolve',
    version: 1,
    authority: caller.authority
  })
  if (!isVerified) {
    throw new Error('scope_denied')
  }
  const missing = { state: 'missing' } as const
  if (typeof input !== 'object' || input === null || !('type' in input) || !('id' in input)) {
    return missing
  }
  const listed = await ctx.resourceViews.list({ projectKey })
  if (listed.status !== 'listed') {
    throw new Error(listed.reason)
  }
  const view = listed.views.find(({ viewId }) => viewId === input.id)
  return view && input.type === VIEW_RECORD
    ? ({ state: 'found', title: view.title, revision: String(view.revision) } as const)
    : missing
}
