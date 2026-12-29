import { z } from 'zod'
import { issuesLookDuplicate } from '../../plugins/issues/src/issue-similarity'
import {
  ISSUE_DEFAULT_STALE_DAYS,
  ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS,
  isIssueClosed,
  issueLabelColorForName,
  type IssueActivity,
  type IssueActor,
  type IssueDetail,
  type IssueLabel,
  type IssueLocation,
  type IssueProjectSettings,
  type IssueRecord,
  type IssueSummary,
  type IssueSavedView,
  type IssueTriageItem,
  type IssuesErrorCode
} from '../../plugins/issues/src/issue-types'
import {
  IssueCommentInputSchema,
  IssueCreateInputSchema,
  IssueListQuerySchema,
  IssueRefSchema,
  IssueUpdateInputSchema,
  IssueViewDeleteInputSchema,
  IssueViewSaveInputSchema
} from '../../plugins/issues/src/issues-params'

export const projectKey = 'project:p-quirky'
const target = { project: projectKey }
const day = 86_400_000
const human: IssueActor = { kind: 'human' }
const agent: IssueActor = { kind: 'agent', tool: 'Codex', model: null, session: {} }
const listQuery = IssueListQuerySchema.omit({ target: true }).extend({
  before: z.number().int().positive().optional()
})
const action = z.object({
  projectKey: z.literal(projectKey),
  name: z.string(),
  input: z.record(z.string(), z.unknown())
})
const similarQuery = IssueCreateInputSchema.pick({ title: true, location: true })
const noArgs = z.strictObject({})
const ok = <T>(value: T) => ({ ok: true, value })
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

type Sample = {
  issue: Pick<IssueRecord, 'title' | 'kind' | 'priority' | 'status'> &
    Partial<Pick<IssueRecord, 'description' | 'location' | 'filedBy' | 'cancelReason'>>
  labels: string[]
  age: number
}

const samples: Sample[] = [
  {
    issue: {
      title: 'Keep the selected issue visible after refresh',
      kind: 'bug',
      priority: 'high',
      status: 'in_progress',
      description:
        'Refreshing the tracker while a report is open should preserve the selection and list scroll position. Check both the split view and the narrow layout.',
      location: { path: 'plugins/issues/src/ui/tracker.js' }
    },
    labels: ['Desktop', 'Tracker'],
    age: 6
  },
  {
    issue: {
      title: 'Make keyboard focus clearer in the filter bar',
      kind: 'task',
      priority: 'medium',
      status: 'todo'
    },
    labels: ['Accessibility', 'Tracker'],
    age: 5
  },
  {
    issue: {
      title: 'Cover reconnecting with an unsent issue draft',
      kind: 'test_gap',
      priority: 'urgent',
      status: 'triage',
      filedBy: agent
    },
    labels: ['Drafts'],
    age: 4
  },
  {
    issue: {
      title: 'Show a keyboard shortcut for switching board lanes',
      kind: 'idea',
      priority: 'low',
      status: 'backlog'
    },
    labels: ['Accessibility'],
    age: 3
  },
  {
    issue: {
      title: 'Explain why an issue cannot be moved',
      kind: 'task',
      priority: 'none',
      status: 'done'
    },
    labels: ['Tracker'],
    age: 2
  },
  {
    issue: {
      title: 'Add a second refresh button to the issue list',
      kind: 'idea',
      priority: 'none',
      status: 'canceled',
      cancelReason: 'wont_do'
    },
    labels: ['Desktop'],
    age: 1
  }
]

export function createIssuesData(empty: boolean): (id: string, args: unknown) => unknown {
  const session = {
    owner: true,
    reviewer: true,
    ready: true,
    importFailure: null,
    projects: [
      {
        key: projectKey,
        name: 'Quirky',
        detached: false,
        workspaces: [],
        workspaceLabels: {},
        groups: []
      }
    ],
    groups: []
  }
  const settings: IssueProjectSettings = {
    projectKey,
    prefix: 'QRK',
    staleDays: ISSUE_DEFAULT_STALE_DAYS,
    triageSeenAt: null
  }
  const issues = new Map<string, IssueDetail>()
  const labels = new Map<string, IssueLabel>()
  const views = new Map<string, IssueSavedView>()
  let revision = 0
  let nextIssue = 1
  let nextActivity = 1
  let nextView = 1

  function issueLabels(names: string[]): IssueLabel[] {
    const result = new Set<IssueLabel>()
    for (const raw of names) {
      const name = raw.trim()
      if (!name) {
        continue
      }
      const key = name.toLowerCase()
      const label = labels.get(key) ?? { name, color: issueLabelColorForName(name) }
      labels.set(key, label)
      result.add(label)
    }
    return [...result].sort((a, b) => a.name.localeCompare(b.name))
  }

  function activity(
    detail: IssueDetail,
    event: Omit<IssueActivity, 'id' | 'subjectId' | 'subjectUid'>
  ) {
    detail.activity.push({
      id: `activity-${nextActivity++}`,
      subjectId: detail.issue.id,
      subjectUid: detail.issue.uid,
      ...event
    })
  }

  function insert(fields: Sample['issue'], names: string[], at: number): IssueDetail {
    const number = nextIssue++
    const issue: IssueRecord = {
      uid: `issue-${number}`,
      id: `${settings.prefix}-${number}`,
      projectKey,
      number,
      cancelReason: null,
      description: '',
      location: null,
      filedBy: human,
      ...fields,
      labels: issueLabels(names),
      relations: [],
      linkedWork: [],
      workedBy: null,
      aliases: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
      lastTouchedAt: at
    }
    const detail: IssueDetail = { issue, activity: [] }
    activity(detail, { type: 'created', actor: issue.filedBy, at })
    issues.set(issue.id, detail)
    revision++
    return detail
  }

  if (!empty) {
    const now = Date.now()
    for (const sample of samples) {
      const detail = insert(sample.issue, sample.labels, now - sample.age * day)
      if (detail.issue.number === 1) {
        comment(
          detail,
          human,
          'I can reproduce this in the split view after switching to the board and back.',
          now - 5 * day
        )
        comment(
          detail,
          agent,
          'The narrow layout needs the same check. Refresh should leave the details open without moving focus.',
          now - day
        )
      }
    }
  }

  const records = () => [...issues.values()].map(({ issue }) => issue)
  function needsTriage(issue: IssueRecord, cutoff: number): boolean {
    return issue.status === 'triage' || (issue.status === 'backlog' && issue.lastTouchedAt < cutoff)
  }

  function triage(): IssueTriageItem[] {
    const cutoff = Date.now() - settings.staleDays * day
    return records()
      .filter((issue) => needsTriage(issue, cutoff))
      .map((issue) => {
        const duplicateHint = matches(issue)
          .filter((match) => match.issue.uid !== issue.uid)
          .slice(0, 3)
          .map(({ issue: { id, title, status } }) => ({ id, title, status }))
        return { issue, stale: issue.status === 'backlog', duplicateHint }
      })
  }
  function summary(): IssueSummary {
    const cutoff = Date.now() - settings.staleDays * day
    let triageCount = 0
    let openCount = 0
    for (const { issue } of issues.values()) {
      if (needsTriage(issue, cutoff)) {
        triageCount++
      }
      if (!isIssueClosed(issue.status)) {
        openCount++
      }
    }
    return {
      revision,
      perProject: [
        { projectKey, prefix: settings.prefix, triageCount, openCount, workflowPendingCount: 0 }
      ]
    }
  }
  function matches(candidate: { title: string; location: IssueLocation | null }) {
    const recent = Date.now() - ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS * day
    return records().flatMap((issue) => {
      const possibleRegression = isIssueClosed(issue.status)
      return (!possibleRegression || issue.lastTouchedAt >= recent) &&
        issuesLookDuplicate(candidate, issue)
        ? [{ issue, possibleRegression }]
        : []
    })
  }
  function touch(detail: IssueDetail, at: number) {
    detail.issue = {
      ...detail.issue,
      revision: detail.issue.revision + 1,
      updatedAt: at,
      lastTouchedAt: at
    }
    revision++
  }
  function comment(detail: IssueDetail, actor: IssueActor, body: string, at: number) {
    activity(detail, { type: 'comment', actor, body, at })
    touch(detail, at)
    return ok({ issue: detail.issue, revision })
  }

  function invoke(id: string, args: unknown): unknown {
    if (id === 'panel.projects') {
      return session
    }
    if (id === 'workflow.settings' && noArgs.safeParse(args).success) {
      return ok({ paused: false, hostMaxActive: 1, activeOnHost: 0, heldByPause: 0, version: 0 })
    }
    if (id !== 'panel.action') {
      return unsupported(id)
    }
    const { name, input } = action.parse(args)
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
        settings.triageSeenAt = Date.now()
        return ok({ ...settings })
      case 'settings':
        return ok({ ...settings })
      case 'labels':
        return ok([...labels.values()].sort((a, b) => a.name.localeCompare(b.name)))
      case 'views':
        return ok([...views.values()])
      case 'view.save': {
        const { name, filter } = IssueViewSaveInputSchema.parse({ ...input, target })
        const view = { id: `view-${nextView++}`, name, filter, projectKey, createdAt: Date.now() }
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
          Date.now()
        )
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
        const at = Date.now()
        detail.issue = { ...before, ...fields }
        touch(detail, at)
        const moved = status !== before.status
        activity(detail, {
          type: moved ? 'status' : 'edit',
          actor: human,
          at,
          ...(moved ? { from: { status: before.status }, to: { status } } : {})
        })
        return ok({ issue: detail.issue, revision })
      }
      case 'comment': {
        const { id, body } = IssueCommentInputSchema.parse(input)
        const detail = issues.get(id.toUpperCase())
        return detail
          ? comment(detail, human, body, Date.now())
          : fail('not_found', `Issue ${id} was not found.`)
      }
      case 'approval.list':
      case 'workflow.starters':
        return ok([])
      case 'decisions':
        return ok({ items: [], cursor: null })
      case 'notices':
        return ok({ items: [], before: null })
      case 'start.pending':
        return ok({ records: [], more: false })
      case 'recovery.list':
        return ok({ records: [], more: false, receipt: null })
      case 'workflow.list':
        return ok({ workflows: [] })
      case 'workflow.runs.list':
        return ok({ runs: [], recent: [], beforeRunId: null, beforeEventId: null })
      default:
        return unsupported(name)
    }
  }

  return (id, args) => {
    try {
      return invoke(id, args)
    } catch (error) {
      if (error instanceof z.ZodError) {
        return fail('invalid_argument', error.issues[0]?.message ?? 'Invalid Issues request.')
      }
      throw error
    }
  }
}
