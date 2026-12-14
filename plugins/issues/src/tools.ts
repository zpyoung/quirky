import { z } from 'zod'
import type { Invocation } from '@quirky/plugin-sdk'
import * as p from './issues-params'
import * as w from './workflows/workflow-params'

const instructions = [
  'Work within the selected project. Start with list or triage and show the relevant issue before editing.',
  'Search for duplicates before filing. Only set notDuplicate after checking the suggested matches.',
  'Use display IDs in conversation. Pass ifRevision from the current record to update or decision_update. Refresh on conflict.',
  'Claim one ready issue at a time. Link work you can identify and add a comment explaining the outcome.',
  'Check workflow_matches and workflow_preview before suggesting automation. An owner must review approvals and starts.'
].join(' ')

// Deliberately omit owner actions, provider exports, jobs and approval receipts.
// The public names also meet MCP's portable tool-name restrictions.
const definitions: [string, string, z.ZodObject][] = [
  [
    'list',
    'Search the project by text, status, priority, labels or readiness.',
    p.IssueListQuerySchema
  ],
  ['show', 'Inspect an issue, activity and links by ID.', p.IssueRefSchema],
  ['create', 'File an issue and check for possible duplicates.', p.IssueCreateInputSchema],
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
  ['decisions', 'List decisions in this project.', p.DecisionListInputSchema],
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

const tools = definitions.map(([id, description, schema]) => {
  const { target, projectKey, ...rest } = schema.shape
  const input = z.strictObject(rest)
  const { $schema: _, ...json } = z.toJSONSchema(input, { io: 'input' })
  return {
    id,
    input,
    target,
    projectKey,
    info: {
      name: id.replaceAll('.', '_'),
      description,
      inputSchema: { ...json, properties: json.properties ?? {} }
    }
  }
})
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
  if (
    !caller ||
    !['local-cli', 'desktop', 'paired-device'].includes(caller.kind) ||
    caller.projectKeys.length !== 1 ||
    caller.projectKeys[0] !== params.projectKey
  ) {
    throw new Error('scope_denied')
  }
  if (params.method === 'list') {
    return { skill: { name: 'issues', instructions }, tools: tools.map((tool) => tool.info) }
  }
  const tool = tools.find((t) => t.info.name === params.name)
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
