import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { buildTurnScope, mentionsWholeWord } from './avatar-turn-scope'

const ACTIONS = PluginRunActionParams.omit({ input: true })
  .extend({
    createSummary: z.string().trim().min(1).max(128).optional(),
    inputSchema: z.looseObject({
      type: z.literal('object'),
      properties: z.record(z.string(), z.union([z.boolean(), z.looseObject({})])),
      required: z.array(z.string()).optional()
    })
  })
  .passthrough()
  .array()
const PROJECTS = z.looseObject({
  projects: z.array(
    z.looseObject({
      id: z.string(),
      displayName: z.string(),
      sourceRepoIds: z.array(z.string())
    })
  )
})
const FOLDERS = z.looseObject({
  folderWorkspaces: z.array(z.looseObject({ id: z.string(), name: z.string() }))
})

export type AvatarPluginCreation = {
  context: AvatarRuleContext
  inScope: boolean
  summary: string
  actionDetails: string[]
}

/** Validates avatar plugin writes before consent; only reviewed creations gain project scope. */
export async function planPluginCreation(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
): Promise<AvatarPluginCreation | null> {
  if (frame.bot !== undefined || call.method !== 'plugins.runAction') {
    return null
  }
  const parsed = PluginRunActionParams.safeParse(call.params)
  if (!parsed.success) {
    return null
  }
  const params = parsed.data
  const catalog = await svc.deps.rpc.call(frame.hostId, 'plugins.listActions', {}).then(
    (value) => ACTIONS.safeParse(value),
    () => null
  )
  const action = catalog?.success
    ? catalog.data.find(
        (candidate) =>
          candidate.pluginKey === params.pluginKey &&
          candidate.projectKey === params.projectKey &&
          candidate.name === params.name &&
          candidate.version === params.version
      )
    : undefined
  if (action === undefined) {
    return null
  }
  if (action.generation !== params.generation) {
    throw svc.refuse(
      frame,
      'invalid_args',
      'No action ran. Refresh plugins.listActions on this host and retry with its current generation and input schema.'
    )
  }
  let inputSchema: z.ZodType
  try {
    inputSchema = z.fromJSONSchema(action.inputSchema)
  } catch {
    return null
  }
  const checked = inputSchema.safeParse(params.input)
  if (!checked.success) {
    const fields = checked.error.issues.map(
      (issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`
    )
    throw svc.refuse(
      frame,
      'invalid_args',
      `No action ran. Fix the fields before retrying: ${fields.join('; ')}`
    )
  }
  if (action.createSummary === undefined) {
    return null
  }
  const identity = await creationProject(svc, frame, params.projectKey)
  const title = typeof params.input.title === 'string' ? params.input.title : params.name
  const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
  return {
    context: identity?.context ?? { workstreamId: null, repoId: null, projectId: null },
    inScope: identity?.inScope ?? false,
    summary: `${action.createSummary} “${title}” in ${identity?.label ?? params.projectKey}${host}`,
    actionDetails: Object.entries(params.input).map(
      ([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`
    )
  }
}

async function creationProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string
): Promise<{ context: AvatarRuleContext; label: string; inScope: boolean } | null> {
  const { rpc } = svc.deps
  const turn = frame.turn
  try {
    if (projectKey.startsWith('project:')) {
      const { projects } = PROJECTS.parse(await rpc.call(frame.hostId, 'project.list', {}))
      const project = projects.find((candidate) => `project:${candidate.id}` === projectKey)
      if (project === undefined) {
        return null
      }
      const [repoId] = project.sourceRepoIds
      const uniqueRepo =
        repoId !== undefined &&
        project.sourceRepoIds.length === 1 &&
        projects.filter((candidate) => candidate.sourceRepoIds.includes(repoId)).length === 1
      const scope =
        turn?.origin === 'user'
          ? await buildTurnScope(turn, { rpc, hostIds: () => [frame.hostId] })
          : null
      return {
        label: project.displayName,
        context: {
          workstreamId: null,
          repoId: project.sourceRepoIds.length === 1 ? repoId : null,
          projectId: project.id
        },
        inScope:
          scope !== null &&
          (scope.projectIds.includes(project.id) || (uniqueRepo && scope.repoIds.includes(repoId)))
      }
    }
    const { folderWorkspaces } = FOLDERS.parse(
      await rpc.call(frame.hostId, 'folderWorkspace.list', {})
    )
    const folder = folderWorkspaces.find(
      (candidate) => folderWorkspaceKey(candidate.id) === projectKey
    )
    if (folder === undefined) {
      return null
    }
    const screen = turn?.screenContext
    return {
      label: folder.name,
      context: { workstreamId: null, repoId: null, projectId: null },
      inScope:
        turn?.origin === 'user' &&
        ((folderWorkspaces.filter((candidate) => candidate.name === folder.name).length === 1 &&
          mentionsWholeWord(turn.userText ?? '', folder.name)) ||
          (screen !== null &&
            screen !== undefined &&
            (screen.hostId ?? AVATAR_LOCAL_HOST_ID) === frame.hostId &&
            screen.worktreeId === projectKey))
    }
  } catch {
    return null
  }
}
