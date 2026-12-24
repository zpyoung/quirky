import { z } from 'zod'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'

type RunActionParams = z.infer<typeof PluginRunActionParams>
type CatalogAction = Omit<RunActionParams, 'input'>

const CANCEL_REASONS: Record<string, string> = {
  wont_do: 'it won’t be done',
  duplicate: 'it duplicates another issue',
  already_fixed: 'it’s already fixed',
  cannot_reproduce: 'it can’t be reproduced'
}

const SHOWN_ISSUE = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({
    issue: z.looseObject({ id: z.string(), title: z.string(), status: z.string() })
  })
})

/**
 * Names an issue edit for its consent card. The title and current status come from the issue as
 * its owning host reads it, never from the avatar's input; when that read fails the card says so.
 */
export async function describeIssueUpdate(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  verb: string,
  actions: readonly CatalogAction[],
  readIssue: boolean
): Promise<string> {
  const { id, status, cancelReason } = params.input
  const target = typeof status === 'string' ? status : null
  const reason =
    target === 'canceled' && typeof cancelReason === 'string'
      ? (CANCEL_REASONS[cancelReason] ?? cancelReason)
      : null
  const head = `${verb} ${String(id)}`
  const to = target === null ? '' : ` to ${target}`
  if (!readIssue) {
    return `${head}${to}${reason === null ? '' : ` (${reason})`}`
  }
  const issue = await readHostIssue(svc, frame, params, actions)
  if (issue === null) {
    const notes = [reason, 'Quirky couldn’t read this issue’s title or status'].filter(
      (note) => note !== null
    )
    return `${head}${to} (${notes.join('; ')})`
  }
  const change =
    target === null
      ? ` (${issue.status})`
      : issue.status === target
        ? to
        : ` from ${issue.status}${to}`
  return `${head} “${issue.title}”${change}${reason === null ? '' : ` (${reason})`}`
}

async function readHostIssue(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  actions: readonly CatalogAction[]
): Promise<{ title: string; status: string } | null> {
  const show = actions.find(
    (action) =>
      action.pluginKey === params.pluginKey &&
      action.projectKey === params.projectKey &&
      action.name === 'show' &&
      action.readOnly === true
  )
  if (show === undefined) {
    return null
  }
  try {
    const result = SHOWN_ISSUE.safeParse(
      await svc.deps.rpc.call(frame.hostId, 'plugins.runAction', {
        pluginKey: show.pluginKey,
        generation: show.generation,
        projectKey: show.projectKey,
        version: show.version,
        name: show.name,
        readOnly: true,
        input: { id: params.input.id }
      })
    )
    return result.success && result.data.value.issue.id === params.input.id
      ? result.data.value.issue
      : null
  } catch {
    return null
  }
}
