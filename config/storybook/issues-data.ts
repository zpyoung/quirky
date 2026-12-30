import { z } from 'zod'
import type { PluginsApi } from '../../src/preload/api/plugin-host-api'
import { commandsInvokeParams } from '../../src/shared/plugins/plugin-host-api'
import type { StoryEnvironment } from './environment'
import { createSeededIssueLedger, dayOffset, human, ok } from './Plugins/issue-samples'
import { planIssueUndo } from './Plugins/issue-undo'
import { createIssueWorkflows } from './Plugins/issue-workflows'
import { formatDecisionId, formatIssueId } from '../../plugins/issues/src/issue-ids'
import { folderWorkspaceKey } from '../../src/shared/workspace-scope'
import type {
  IssueDetail,
  IssueLocation,
  IssueRecord,
  IssueSavedView,
  IssuesErrorCode
} from '../../plugins/issues/src/issue-types'
import {
  DecisionCreateInputSchema,
  DecisionUpdateInputSchema,
  type DecisionCreateInput,
  IssueCommentInputSchema,
  IssueLabelSetInputSchema,
  IssueSettingsInputSchema,
  IssueCreateInputSchema,
  IssueListQuerySchema,
  IssueRefSchema,
  IssueUndoInputSchema,
  IssueUpdateInputSchema,
  IssueViewDeleteInputSchema,
  IssueViewSaveInputSchema
} from '../../plugins/issues/src/issues-params'

export type IssuesData = {
  projectKey: string
  projectName: string
  problem: string | null
  invoke: (id: string, args: unknown) => unknown
  records: () => IssueRecord[]
  detail: (id: string) => IssueDetail | null
}

const listQuery = IssueListQuerySchema.omit({ target: true }).extend({
  before: z.number().int().positive().optional()
})
const similarQuery = IssueCreateInputSchema.pick({ title: true, location: true })
const noArgs = z.strictObject({})
const fail = (code: IssuesErrorCode, message: string) => ({ ok: false, code, message })
const unsupported = (name: string) =>
  fail('unavailable', `“${name}” is not available in the Storybook preview.`)

function parseLocation(value: string | null | undefined): IssueLocation | null {
  if (!value) {
    return null
  }
  const colon = value.lastIndexOf(':')
  return colon === -1
    ? { path: value }
    : { path: value.slice(0, colon), line: Number(value.slice(colon + 1)) }
}

export const issueGroupId = 'product'

/** One ledger for the lifetime of the host story, not one per dialog opening. */
export function createQuickIssuePanelSession(
  environment: StoryEnvironment,
  onIssueCreated?: (issue: IssueRecord) => void
) {
  const ledger = createIssuesData(environment, { onIssueCreated })
  const sessionToken = crypto.randomUUID()
  const panelAction: PluginsApi['panelAction'] = async ({
    sessionToken: token,
    action,
    params
  }) => {
    if (token !== sessionToken || action !== 'commands.invoke') {
      return {
        ok: false,
        code: 'unavailable',
        error: 'This action is not available in the Issues preview.'
      }
    }
    const { id, args } = commandsInvokeParams.parse(params)
    if (id === 'panel.projects' && ledger.problem) {
      return { ok: false, code: 'unavailable', error: ledger.problem }
    }
    return { ok: true, value: { result: ledger.invoke(id, args) } }
  }
  return { sessionToken, panelAction, viewScope: ledger.projectKey }
}

export function createIssuesData(
  environment: StoryEnvironment,
  {
    group = false,
    readOnly = false,
    exportedDecision,
    workflowProposal = false,
    onIssueCreated
  }: {
    group?: boolean
    readOnly?: boolean
    exportedDecision?: Omit<DecisionCreateInput, 'target'>
    workflowProposal?: boolean
    onIssueCreated?: (issue: IssueRecord) => void
  } = {}
): IssuesData {
  const { workspace, connection, data } = environment
  const folder = workspace === 'folder'
  const remote = connection === 'remote'
  const projectKey = folder ? folderWorkspaceKey('preview-quirky') : 'project:p-quirky'
  const projectName = `Quirky${remote ? ' Remote' : ''}${folder ? ' Folder' : ''}`
  const workspaceKey = folder ? projectKey : 'worktree:repo-quirky::/preview/workspaces/quirky'
  const problem =
    connection === 'offline'
      ? 'The project host is offline. Reconnect to load issues.'
      : connection === 'reconnecting'
        ? 'Reconnecting to the project host. Refresh when the connection is restored.'
        : data === 'error'
          ? 'Could not load issues. Refresh to try again.'
          : null
  const target = { project: projectKey }
  const action = z.strictObject({
    projectKey: z.literal(projectKey),
    name: z.string().min(1),
    input: z.record(z.string(), z.json())
  })
  const secondary = group
    ? createIssuesData({ ...environment, workspace: folder ? 'worktree' : 'folder', data: 'empty' })
    : null
  const groupName = 'Product delivery'
  const session = {
    owner: !remote && !readOnly,
    reviewer: true,
    ready: true,
    importFailure: null,
    projects: [
      {
        key: projectKey,
        name: projectName,
        detached: false,
        workspaces: remote ? [] : [workspaceKey],
        workspaceLabels: remote ? {} : { [workspaceKey]: folder ? projectName : 'quirky' },
        groups: secondary ? [groupName] : []
      },
      ...(secondary
        ? [
            {
              key: secondary.projectKey,
              name: 'Design notes',
              detached: false,
              workspaces: [secondary.projectKey],
              workspaceLabels: { [secondary.projectKey]: 'Design notes' },
              groups: [groupName]
            }
          ]
        : [])
    ],
    groups: secondary
      ? [{ id: issueGroupId, name: groupName, members: [projectKey, secondary.projectKey] }]
      : []
  }
  const workflows = createIssueWorkflows(
    projectKey,
    !problem && data !== 'empty',
    dayOffset,
    workflowProposal
  )
  const {
    settings,
    issues,
    decisions,
    labels,
    revision,
    bumpRevision,
    recordDecision,
    issueLabels,
    activity,
    insert,
    records,
    triage,
    summary,
    matches,
    touch,
    comment
  } = createSeededIssueLedger({
    environment,
    projectKey,
    problem,
    exportedDecision,
    pendingWorkflows: workflows.pendingCount
  })
  const views = new Map<string, IssueSavedView>()
  let nextView = 1

  function invoke(id: string, args: unknown): unknown {
    if (id === 'panel.projects') {
      return session
    }
    if (
      id === 'panel.badge' &&
      z.strictObject({ projectKey: z.literal(projectKey) }).safeParse(args).success
    ) {
      return summary().perProject[0]?.triageCount ?? 0
    }
    if (id === 'workflow.settings') {
      if (problem) {
        return fail('unavailable', problem)
      }
      if (noArgs.safeParse(args).success) {
        return ok(workflows.settings())
      }
      return ok(
        workflows.configure(
          z
            .object({
              paused: z.boolean().optional(),
              hostMaxActive: z.number().optional()
            })
            .parse(args)
        )
      )
    }
    if (
      secondary &&
      z.object({ projectKey: z.literal(secondary.projectKey) }).safeParse(args).success
    ) {
      return secondary.invoke(id, args)
    }
    if (id !== 'panel.action') {
      return unsupported(id)
    }
    const { name, input } = action.parse(args)
    if (problem) {
      return fail('unavailable', problem)
    }
    if (Object.hasOwn(input, 'target') || Object.hasOwn(input, 'projectKey')) {
      return fail('invalid_argument', 'Use the panel project to scope this request.')
    }
    switch (name) {
      case 'inbox': {
        const query = listQuery.parse(input)
        const text = query.text?.trim().toLowerCase()
        const names = query.label?.map((label) => label.trim().toLowerCase())
        const matching = records().filter((issue) => {
          const filer = issue.filedBy.kind === 'human' ? 'human' : 'agent'
          return (
            (!query.status || query.status.includes(issue.status)) &&
            (!query.kind || query.kind.includes(issue.kind)) &&
            (!query.priority || query.priority.includes(issue.priority)) &&
            (!query.filedBy || query.filedBy.includes(filer)) &&
            (!names || issue.labels.some((label) => names.includes(label.name.toLowerCase()))) &&
            (!query.readyOnly || issue.status === 'todo') &&
            !query.worktreeId &&
            (!text ||
              [issue.title, issue.description, issue.id, ...issue.labels.map((label) => label.name)]
                .join(' ')
                .toLowerCase()
                .includes(text))
          )
        })
        const rows = matching.filter((issue) => !query.before || issue.number < query.before)
        const items = rows
          .slice(-40)
          .toReversed()
          .map((issue) => ({
            uid: issue.uid,
            id: issue.id,
            number: issue.number,
            title: issue.title,
            kind: issue.kind,
            status: issue.status,
            priority: issue.priority,
            revision: issue.revision,
            labels: issue.labels.map((label) => label.name).join(', '),
            touched: issue.lastTouchedAt
          }))
        return ok({ items, before: rows.length > 40 ? items.at(-1)?.number : null })
      }
      case 'summary':
        return ok(summary())
      case 'triage':
        return ok({ items: triage(), changedByAgents: [] })
      case 'seen':
        settings.triageSeenAt = dayOffset
        return ok({ ...settings })
      case 'settings':
        return ok({ ...settings })
      case 'configure': {
        const { prefix, staleDays } = IssueSettingsInputSchema.parse({ ...input, projectKey })
        if (!session.owner) {
          return fail('unavailable', 'Change settings on the owning desktop.')
        }
        if (prefix && prefix !== settings.prefix) {
          settings.prefix = prefix
          for (const [id, detail] of issues) {
            const newId = formatIssueId(prefix, detail.issue.number)
            if (id !== newId) {
              issues.delete(id)
              detail.issue = { ...detail.issue, id: newId, aliases: [...detail.issue.aliases, id] }
              issues.set(newId, detail)
            }
          }
          for (const [id, detail] of decisions) {
            const newId = formatDecisionId(prefix, detail.decision.number)
            if (id !== newId) {
              decisions.delete(id)
              detail.decision = {
                ...detail.decision,
                id: newId,
                aliases: [...detail.decision.aliases, id]
              }
              decisions.set(newId, detail)
            }
          }
        }
        settings.staleDays = staleDays ?? settings.staleDays
        return ok({ ...settings })
      }
      case 'label.set': {
        const { name, color } = IssueLabelSetInputSchema.parse({ ...input, target })
        const key = name.trim().toLowerCase()
        const label = labels.get(key) ?? { name: name.trim(), color }
        label.color = color
        labels.set(key, label)
        return ok(label)
      }
      case 'labels':
        return ok([...labels.values()].sort((a, b) => a.name.localeCompare(b.name)))
      case 'views':
        return ok([...views.values()])
      case 'view.save': {
        const { name, filter } = IssueViewSaveInputSchema.parse({ ...input, target })
        const view = { id: `view-${nextView++}`, name, filter, projectKey, createdAt: dayOffset }
        views.set(view.id, view)
        return ok(view)
      }
      case 'view.delete': {
        const { id } = IssueViewDeleteInputSchema.parse(input)
        return views.delete(id) ? ok({ id }) : fail('not_found', `Saved view ${id} was not found.`)
      }
      case 'show': {
        const { id } = IssueRefSchema.parse(input)
        const detail = issues.get(id.toUpperCase())
        return detail ? ok(detail) : fail('not_found', `Issue ${id} was not found.`)
      }
      case 'similar': {
        const { title, location } = similarQuery.parse(input)
        return ok({ matches: matches({ title, location: parseLocation(location) }) })
      }
      case 'create': {
        const fields = IssueCreateInputSchema.parse({ ...input, target })
        const title = fields.title.trim()
        if (!title) {
          return fail('invalid_argument', 'Enter an issue title.')
        }
        const candidate = { title, location: parseLocation(fields.location) }
        const similar = matches(candidate)
        const { issue } = insert(
          {
            ...candidate,
            description: fields.description ?? '',
            kind: fields.kind,
            priority: fields.priority ?? 'none',
            status: fields.status ?? 'backlog'
          },
          fields.labels ?? [],
          dayOffset
        )
        onIssueCreated?.(issue)
        return ok({ kind: 'created', issue, similar: similar.map(({ issue }) => issue) })
      }
      case 'update': {
        const patch = IssueUpdateInputSchema.parse(input)
        const detail = issues.get(patch.id.toUpperCase())
        if (!detail) {
          return fail('not_found', `Issue ${patch.id} was not found.`)
        }
        const before = detail.issue
        if (patch.ifRevision !== undefined && patch.ifRevision !== before.revision) {
          return fail('conflict', 'Issue was changed by someone else.')
        }
        const title = patch.title?.trim() ?? before.title
        const status = patch.status ?? before.status
        const cancelReason =
          status === 'canceled' ? (patch.cancelReason ?? before.cancelReason) : null
        if (!title || (status === 'canceled' && !cancelReason)) {
          return fail(
            'invalid_argument',
            !title ? 'Enter an issue title.' : 'Select a cancellation reason.'
          )
        }
        const fields = {
          title,
          description: patch.description ?? before.description,
          kind: patch.kind ?? before.kind,
          priority: patch.priority ?? before.priority,
          location: patch.location === undefined ? before.location : parseLocation(patch.location),
          labels: patch.labels ? issueLabels(patch.labels) : before.labels,
          status,
          cancelReason
        }
        const at = dayOffset
        detail.issue = { ...before, ...fields }
        touch(detail, at)
        const moved = status !== before.status || cancelReason !== before.cancelReason
        activity(detail, {
          type: moved ? 'status' : 'edit',
          actor: human,
          at,
          ...(moved
            ? {
                from: { status: before.status, cancelReason: before.cancelReason },
                to: { status, cancelReason }
              }
            : {})
        })
        return ok({ issue: detail.issue, revision: revision() })
      }
      case 'undo': {
        const { activityId } = IssueUndoInputSchema.parse(input)
        const plan = planIssueUndo(issues.values(), activityId)
        if (!plan.ok) {
          return fail(plan.code, plan.message)
        }
        const { detail, issue, from, to } = plan
        const at = Date.now()
        detail.issue = issue
        touch(detail, at)
        activity(detail, { type: 'undo', actor: human, at, from, to })
        return ok({ issue: detail.issue, revision: revision() })
      }
      case 'comment': {
        const { id, body } = IssueCommentInputSchema.parse(input)
        const detail = issues.get(id.toUpperCase())
        return detail
          ? comment(detail, human, body, dayOffset)
          : fail('not_found', `Issue ${id} was not found.`)
      }
      case 'decisions':
        return ok({
          items: [...decisions.values()].toReversed().map(({ decision }) => decision),
          cursor: null
        })
      case 'decision.show': {
        const { id } = IssueRefSchema.parse(input)
        const detail = decisions.get(id.toUpperCase())
        return detail ? ok(detail) : fail('not_found', `Decision ${id} was not found.`)
      }
      case 'decision.create':
        return recordDecision(DecisionCreateInputSchema.parse({ ...input, target }))
      case 'decision.update': {
        const { id, ifRevision, ...changes } = DecisionUpdateInputSchema.parse(input)
        const detail = decisions.get(id.toUpperCase())
        if (!detail) {
          return fail('not_found', `Decision ${id} was not found.`)
        }
        if (ifRevision !== undefined && ifRevision !== detail.decision.revision) {
          return fail('conflict', 'Decision was changed by someone else.')
        }
        detail.decision = {
          ...detail.decision,
          ...changes,
          revision: detail.decision.revision + 1,
          updatedAt: dayOffset
        }
        return ok({ decision: detail.decision, revision: bumpRevision() })
      }
      case 'notices':
        return ok({ items: [], before: null })
      case 'start.pending':
        return ok({ records: [], more: false })
      case 'recovery.list':
        return ok({ records: [], more: false, receipt: null })
      default: {
        const response = workflows.invoke(name, input)
        return response === undefined ? unsupported(name) : ok(response)
      }
    }
  }

  function request(id: string, args: unknown) {
    try {
      return structuredClone(invoke(id, args))
    } catch (error) {
      if (error instanceof z.ZodError) {
        return fail('invalid_argument', error.issues[0]?.message ?? 'Invalid Issues request.')
      }
      throw error
    }
  }

  return {
    projectKey,
    projectName,
    problem,
    invoke: request,
    records: () => structuredClone(records()),
    detail: (id) => structuredClone(issues.get(id.toUpperCase()) ?? null)
  }
}
