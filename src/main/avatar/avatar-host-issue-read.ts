import { z } from 'zod'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarRpcPort } from './avatar-rpc-port'

type RunActionParams = z.infer<typeof PluginRunActionParams>
export type PluginCatalogAction = Omit<RunActionParams, 'input'>

const SHOWN_ISSUE = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({
    issue: z.looseObject({ id: z.string(), title: z.string().nullish(), status: z.string() })
  })
})

export type HostIssueRead = {
  title: string | null
  status: string
  /** The read that answered, for a caller that runs it in place of a write. */
  params: RunActionParams
}

/** Reads an issue through its plugin's read-only `show` action, or null when its host can't. */
export async function readHostIssue(
  rpc: AvatarRpcPort,
  hostId: string,
  actions: readonly PluginCatalogAction[],
  target: Pick<RunActionParams, 'pluginKey' | 'projectKey'> & {
    id: RunActionParams['input'][string]
  }
): Promise<HostIssueRead | null> {
  const show = actions.find(
    (action) =>
      action.pluginKey === target.pluginKey &&
      action.projectKey === target.projectKey &&
      action.name === 'show' &&
      action.readOnly === true
  )
  if (show === undefined) {
    return null
  }
  const params: RunActionParams = {
    pluginKey: show.pluginKey,
    generation: show.generation,
    projectKey: show.projectKey,
    version: show.version,
    name: show.name,
    readOnly: true,
    input: { id: target.id }
  }
  try {
    const shown = SHOWN_ISSUE.safeParse(await rpc.call(hostId, 'plugins.runAction', params))
    if (!shown.success || shown.data.value.issue.id !== target.id) {
      return null
    }
    const { title, status } = shown.data.value.issue
    return { title: title ?? null, status, params }
  } catch {
    return null
  }
}
