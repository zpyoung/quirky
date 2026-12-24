import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import * as issueRequest from './avatar-issue-request'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { buildTurnScope, mentionsWholeWord } from './avatar-turn-scope'
import {
  issueContentMatch,
  requestsIssueFiling,
  requestsWorkstreamIssue
} from './avatar-issue-request'
import { describeIssueUpdate, withIssueTitle } from './avatar-issue-update-summary'

const ACTIONS = PluginRunActionParams.omit({ input: true })
  .extend({
    createSummary: z.string().trim().min(1).max(128).optional(),
    statusSummary: z.string().trim().min(1).max(128).optional(),
    readOnly: z.boolean().optional(),
    listedInFull: z.literal(true).optional(),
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

// a refusal past this size could be cut before the avatar reads it, like an oversized listing
const SCHEMA_HINT_LIMIT = 8 * 1024

function schemaHint(action: z.infer<typeof ACTIONS>[number]): string {
  const schema = JSON.stringify(action.inputSchema)
  return schema.length > SCHEMA_HINT_LIMIT ? '' : ` Its input schema is ${schema}`
}

export type AvatarPluginCreation = {
  context: AvatarRuleContext
  inScope: boolean
  summary: string
  actionDetails: string[]
}

/** Validates plugin writes before consent, binding creations and requested issue statuses to their project. */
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
    const listed = catalog?.success
      ? catalog.data.filter(
          (candidate) =>
            candidate.pluginKey === params.pluginKey && candidate.projectKey === params.projectKey
        )
      : []
    // an older host or a cut listing can omit real actions, which the host may still run
    if (!listed.some((candidate) => candidate.listedInFull === true)) {
      return null
    }
    const generations = [...new Set(listed.map((candidate) => candidate.generation))]
    throw svc.refuse(
      frame,
      'invalid_args',
      `No action ran. ${params.pluginKey} has no action named "${params.name}" for ${params.projectKey}. Its listed actions are: ${listed.map((candidate) => candidate.name).join(', ')}. Its current generation is ${generations.join(' or ')}. Retry with the exact listed name and that generation.`
    )
  }
  if (action.generation !== params.generation) {
    throw svc.refuse(
      frame,
      'invalid_args',
      `No action ran. ${params.pluginKey} is at generation ${action.generation} for ${params.projectKey}, not ${params.generation}. Retry ${action.name} with that generation. Refresh plugins.listActions only if the retry is refused again.${schemaHint(action)}`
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
      `No action ran. Fix the fields before retrying: ${fields.join('; ')}.${schemaHint(action)}`
    )
  }
  const issueUpdate = action.statusSummary !== undefined
  if (
    issueUpdate &&
    params.input.status === 'canceled' &&
    params.input.cancelReason === undefined
  ) {
    throw svc.refuse(
      frame,
      'invalid_args',
      'No action ran. Canceling an issue requires cancelReason: wont_do, duplicate, already_fixed or cannot_reproduce. Use the reason the user gave before retrying.'
    )
  }
  if (action.createSummary === undefined && !issueUpdate) {
    return null
  }
  const projectFrame =
    !issueUpdate && frame.turn !== null
      ? { ...frame, turn: { ...frame.turn, screenContext: null } }
      : frame
  const identity = await avatarPluginProject(svc, projectFrame, params.projectKey, !issueUpdate)
  const content = issueContentMatch(frame, params.input)
  const creationPermitted = issueRequest.permitsIssueCreation(frame)
  const dictationPermitted = issueRequest.permitsDictatedIssue(frame, params)
  const dictatedIssue =
    dictationPermitted &&
    identity !== null &&
    !identity.inScope &&
    content !== 'none' &&
    action.createSummary !== undefined &&
    frame.hostId === AVATAR_LOCAL_HOST_ID &&
    requestsIssueFiling(frame, params) &&
    (await hasNoNamedProject(svc, frame, true))
  const namedWorkstream =
    creationPermitted &&
    identity !== null &&
    !identity.inScope &&
    !dictatedIssue &&
    content !== 'none' &&
    action.createSummary !== undefined &&
    params.name === 'create' &&
    !frame.dryRun &&
    requestsWorkstreamIssue(frame) &&
    (await hasNoNamedProject(svc, frame, true)) &&
    catalog?.success === true &&
    (await namesWorkstreamProject(svc, frame, params.projectKey, catalog.data))
  if ((dictatedIssue || namedWorkstream) && content !== 'exact') {
    throw svc.refuse(
      frame,
      'invalid_args',
      'No action ran. Use a title copied from the user’s request, without adding work to it, then retry. Their request already supplies consent for that issue.'
    )
  }
  let requestedIssueUpdate =
    issueUpdate &&
    identity !== null &&
    svc.issueRequests.requestsUpdate(frame, params, identity.inScope)
  if (
    issueUpdate &&
    identity !== null &&
    !requestedIssueUpdate &&
    svc.issueRequests.requestsUpdate(frame, params, true) &&
    (await hasNoNamedProject(svc, frame)) &&
    catalog?.success === true &&
    (await namesUniqueIssueProject(svc, frame, params, catalog.data))
  ) {
    requestedIssueUpdate = true
  }
  const title = typeof params.input.title === 'string' ? params.input.title : params.name
  const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
  const described =
    action.statusSummary !== undefined
      ? await describeIssueUpdate(
          svc,
          frame,
          params,
          action.statusSummary,
          catalog?.success ? catalog.data : [],
          !requestedIssueUpdate
        )
      : { change: `${action.createSummary} “${title}”`, title: null }
  const scopedWork =
    !issueUpdate &&
    identity?.inScope === true &&
    ((dictationPermitted &&
      content === 'exact' &&
      (issueRequest.requestsScopedIssue(frame, params.input.title) ||
        (requestsIssueFiling(frame, params) &&
          (await requestedWorkInProject(svc, projectFrame, params.projectKey, true))))) ||
      (creationPermitted && (await requestedWorkInProject(svc, projectFrame, params.projectKey))))
  if (identity !== null && !issueUpdate) {
    identity.inScope = scopedWork
  }
  return {
    context: identity?.context ?? { workstreamId: null, repoId: null, projectId: null },
    inScope: issueUpdate
      ? requestedIssueUpdate
      : (identity?.inScope ?? false) || dictatedIssue || namedWorkstream,
    summary: withIssueTitle(
      `${described.change} in ${identity?.label ?? params.projectKey}${host}`,
      described.title
    ),
    actionDetails: Object.entries(params.input).map(
      ([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`
    )
  }
}

async function requestedWorkInProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string,
  dictatedFiling = false
): Promise<boolean> {
  const work = issueRequest.scopedIssueWork(frame, dictatedFiling)
  if (work === null || frame.turn === null) {
    return false
  }
  const requested = await avatarPluginProject(
    svc,
    {
      ...frame,
      turn: { ...frame.turn, userText: work.text }
    },
    projectKey,
    true
  )
  if (!requested?.inScope) {
    return false
  }
  if (!work.excluded) {
    return true
  }
  const excluded = await avatarPluginProject(
    svc,
    {
      ...frame,
      turn: { ...frame.turn, userText: work.excluded, screenContext: null }
    },
    projectKey,
    true
  )
  return excluded !== null && !excluded.inScope
}

const ISSUE_LOOKUP = z.union([
  z.looseObject({
    ok: z.literal(true),
    value: z.looseObject({ issue: z.looseObject({ id: z.string() }) })
  }),
  z.looseObject({ ok: z.literal(false), code: z.literal('not_found') })
])

async function namesUniqueIssueProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: z.infer<typeof PluginRunActionParams>,
  actions: z.infer<typeof ACTIONS>
): Promise<boolean> {
  const shows = actions.filter(
    (action) =>
      action.pluginKey === params.pluginKey && action.name === 'show' && action.readOnly === true
  )
  if (!shows.some((action) => action.projectKey === params.projectKey)) {
    return false
  }
  const matches = await Promise.all(
    shows.map(async (action) => {
      try {
        const result = ISSUE_LOOKUP.safeParse(
          await svc.deps.rpc.call(frame.hostId, 'plugins.runAction', {
            pluginKey: action.pluginKey,
            generation: action.generation,
            projectKey: action.projectKey,
            version: action.version,
            name: action.name,
            readOnly: true,
            input: { id: params.input.id }
          })
        )
        if (!result.success) {
          return null
        }
        return result.data.ok
          ? result.data.value.issue.id === params.input.id
            ? action.projectKey
            : null
          : false
      } catch {
        return null
      }
    })
  )
  return (
    !matches.includes(null) &&
    matches.filter((project) => project !== false).length === 1 &&
    matches.includes(params.projectKey)
  )
}

async function hasNoNamedProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  allowProjectFamilies = false
): Promise<boolean> {
  if (frame.turn?.origin !== 'user') {
    return false
  }
  try {
    const scope = await buildTurnScope(
      { ...frame.turn, screenContext: null },
      {
        rpc: svc.deps.rpc,
        hostIds: () => [frame.hostId],
        requireCompleteCatalog: true,
        allowProjectFamilies
      }
    )
    if (scope.projectIds.length > 0 || scope.repoIds.length > 0) {
      return false
    }
    const { folderWorkspaces } = FOLDERS.parse(
      await svc.deps.rpc.call(frame.hostId, 'folderWorkspace.list', {})
    )
    return !folderWorkspaces.some((folder) =>
      mentionsWholeWord(frame.turn?.userText ?? '', folder.name)
    )
  } catch {
    return false
  }
}

const WORKSTREAMS = z.looseObject({
  ok: z.literal(true),
  value: z.array(z.looseObject({ name: z.string() }))
})

function workstreamName(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[“”"‘’'`]/gu, '')
    .replace(/[-_]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .toLowerCase()
    .trim()
}

async function namesWorkstreamProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string,
  actions: z.infer<typeof ACTIONS>
): Promise<boolean> {
  if (frame.dryRun || frame.turn?.origin !== 'user') {
    return false
  }
  const text = workstreamName(frame.turn.userText ?? '')
  if ([...text.matchAll(/\bworkstreams?\b/gu)].length !== 1) {
    return false
  }
  const lists = actions.filter(
    (action) =>
      action.pluginKey === 'quirky.workstreams' &&
      ['workstreams_list', 'list'].includes(action.name)
  )
  const catalogs = await Promise.all(
    lists.map(async (action) => {
      try {
        const result = WORKSTREAMS.safeParse(
          await svc.deps.rpc.call(frame.hostId, 'plugins.runAction', {
            pluginKey: action.pluginKey,
            generation: action.generation,
            projectKey: action.projectKey,
            version: action.version,
            name: action.name,
            input: {}
          })
        )
        return result.success
          ? result.data.value.map((workstream) => ({
              projectKey: action.projectKey,
              name: workstreamName(workstream.name)
            }))
          : null
      } catch {
        return null
      }
    })
  )
  // an unavailable project could contain the same name, so uniqueness is not established
  if (catalogs.some((catalog) => catalog === null)) {
    return false
  }
  const workstreams = catalogs.flatMap((catalog) => catalog ?? [])
  const matches = workstreams.filter((workstream) => {
    const parts = workstream.name.split(' ')
    return parts.some((_, index) =>
      mentionsWholeWord(text, `${parts.slice(0, index + 1).join(' ')} workstream`)
    )
  })
  return matches.length === 1 && matches[0].projectKey === projectKey
}

/** Resolves the plugin's project on its owning host; names alone never authorize a write. */
export async function avatarPluginProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string,
  allowProjectFamilies = false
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
          ? await buildTurnScope(turn, {
              rpc,
              hostIds: () => [frame.hostId],
              allowProjectFamilies
            })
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
