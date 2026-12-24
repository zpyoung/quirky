import { z } from 'zod'
import type { Invocation } from '@quirky/plugin-sdk'
import * as p from './issues-params'
import * as w from './workflows/workflow-params'
import { instructions, ruleInstructions } from './agent-guide'

const CREATE_DESCRIPTION = 'File an issue and check for possible duplicates.'

// Deliberately omit owner actions, provider exports, jobs and approval receipts.
// The public names also meet MCP's portable tool-name restrictions.
const definitions: [string, string, z.ZodObject][] = [
  [
    'list',
    'Search the project by text, status, priority, labels or readiness.',
    p.IssueListQuerySchema
  ],
  ['show', 'Inspect an issue, activity and links by ID.', p.IssueRefSchema],
  ['create', CREATE_DESCRIPTION, p.IssueCreateInputSchema],
  [
    'update',
    'Edit an issue or transition its status with a revision check.',
    p.IssueUpdateInputSchema
  ],
  ['comment', 'Add a comment to an issue.', p.IssueCommentInputSchema],
  ['relate', 'Add or remove a relationship between two issues.', p.IssueRelateInputSchema],
  ['link', 'Add or remove a reference to existing work.', p.IssueLinkInputSchema],
  ['claim', 'Atomically claim the next ready issue.', p.IssueClaimInputSchema],
  ['triage', 'Find stale and recently filed issues.', p.IssueTriageQuerySchema],
  ['seen', 'Mark the current triage queue seen.', p.IssueTriageSeenInputSchema],
  ['undo', 'Undo a reversible activity by ID.', p.IssueUndoInputSchema],
  ['summary', 'Read issue counts for this project.', p.IssueSummaryQuerySchema],
  ['settings', 'Read the project prefix and stale threshold.', p.IssueSettingsGetInputSchema],
  ['labels', 'List project labels.', p.IssueLabelListInputSchema],
  ['label.set', 'Create a label or change its color.', p.IssueLabelSetInputSchema],
  ['views', 'List saved filters.', p.IssueViewListInputSchema],
  ['view.save', 'Create or revise a saved filter.', p.IssueViewSaveInputSchema],
  ['view.delete', 'Delete a saved filter.', p.IssueViewDeleteInputSchema],
  [
    'decisions',
    'Page through decision summaries. Pass the returned cursor for older records.',
    p.DecisionListInputSchema
  ],
  ['decision.show', 'Inspect a decision by ID.', p.DecisionGetInputSchema],
  ['decision.create', 'Record a decision and its context.', p.DecisionCreateInputSchema],
  ['decision.update', 'Revise or supersede a decision.', p.DecisionUpdateInputSchema],
  ['workflow.list', 'List automation rules.', w.IssueWorkflowListParamsSchema],
  ['workflow.get', 'Inspect a rule revision and YAML.', w.IssueWorkflowGetParamsSchema],
  ['workflow.validate', 'Validate a rule without saving it.', w.IssueWorkflowValidateParamsSchema],
  ['workflow.matches', 'Inspect matching issues for a rule.', w.IssueWorkflowMatchesParamsSchema],
  ['workflow.preview', 'Preview proposed automation effects.', w.IssueWorkflowPreviewParamsSchema],
  ['workflow.test', 'Test a rule against an issue.', w.IssueWorkflowTestParamsSchema],
  ['workflow.runs.list', 'Browse automation history.', w.IssueWorkflowRunsListParamsSchema],
  ['workflow.runs.get', 'Inspect one automation run.', w.IssueWorkflowRunsGetParamsSchema]
]

const authoring: typeof definitions = [
  [
    'workflow.save',
    'Create a disabled rule or revise the current YAML.',
    w.IssueWorkflowSaveParamsSchema.extend({ ifRevision: z.number().int().nonnegative() })
  ],
  [
    'workflow.setEnabled',
    'Disable a rule or request owner approval to enable it.',
    w.IssueWorkflowSetEnabledParamsSchema
  ],
  [
    'workflow.archive',
    'Stop matching new issues and archive the rule.',
    w.IssueWorkflowRefParamsSchema
  ],
  [
    'workflow.restore',
    'Restore an archived rule in the disabled state.',
    w.IssueWorkflowRefParamsSchema
  ],
  [
    'workflow.reorder',
    'Move the named rules to the front in the given order.',
    w.IssueWorkflowReorderParamsSchema
  ]
]

function buildTool([id, description, schema]: (typeof definitions)[number]) {
  const { target, projectKey, ...rest } = schema.shape
  const input = z.strictObject(rest)
  const { $schema: _, ...json } = z.toJSONSchema(input, { io: 'input' })
  return {
    id,
    input,
    target,
    projectKey,
    info: {
      name: id.replaceAll('.', '_').replace(/[A-Z]/g, '_$&').toLowerCase(),
      description,
      inputSchema: { ...json, properties: json.properties ?? {} }
    }
  }
}

const AVATAR_DUPLICATE_RULE =
  'Leave notDuplicate out at first. If matches come back, read them with show, and set notDuplicate to true only when the request is different work.'

const tools = definitions.map(buildTool)
const cliTools = [...tools, ...authoring.map(buildTool)]
const avatarTools = definitions
  .filter(([id]) => ['list', 'show', 'create', 'update', 'comment'].includes(id))
  .map(([id, description, schema]) => {
    if (id === 'update') {
      return buildTool([id, description, p.IssueUpdateInputSchema.required({ ifRevision: true })])
    }
    if (id === 'create') {
      return buildTool([id, `${description} ${AVATAR_DUPLICATE_RULE}`, schema])
    }
    return buildTool([id, description, schema])
  })

const botTools = avatarTools
  .filter(({ id }) => id !== 'update')
  .map((tool) =>
    tool.id === 'create'
      ? buildTool([
          tool.id,
          CREATE_DESCRIPTION,
          p.IssueCreateInputSchema.omit({ notDuplicate: true })
        ])
      : tool
  )

const request = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('list'), projectKey: z.string() }),
  z.strictObject({
    method: z.literal('call'),
    projectKey: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.json())
  })
])

export function runTool(
  caller: Invocation | undefined,
  raw: unknown,
  run: (id: string, input: unknown) => Promise<unknown>
) {
  const params = request.parse(raw)
  const reviewed = caller?.kind === 'avatar' || caller?.kind === 'bot'
  const cli = caller?.kind === 'local-cli'
  if (
    !caller ||
    (reviewed
      ? !/^[0-9a-f]{64}$/.test(caller.subject)
      : !['local-cli', 'desktop', 'paired-device'].includes(caller.kind)) ||
    caller.projectKeys.length !== 1 ||
    caller.projectKeys[0] !== params.projectKey
  ) {
    throw new Error('scope_denied')
  }
  const available =
    caller.kind === 'bot'
      ? botTools
      : caller.kind === 'avatar'
        ? avatarTools
        : cli
          ? cliTools
          : tools
  if (params.method === 'list') {
    return {
      skill: { name: 'issues', instructions: cli ? instructions + ruleInstructions : instructions },
      tools: available.map((tool) => tool.info)
    }
  }
  const tool = available.find((t) => t.info.name === params.name)
  if (!tool) {
    throw new Error('scope_denied')
  }
  const parsed = tool.input.safeParse(params.input)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'invalid_argument',
      message: 'Input does not match the selected tool schema.'
    }
  }
  return run(tool.id, {
    ...parsed.data,
    ...(tool.target ? { target: { project: params.projectKey } } : {}),
    ...(tool.projectKey ? { projectKey: params.projectKey } : {})
  })
}
