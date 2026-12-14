import { projectCatalog, projectScope } from './project-catalog'
import { z } from 'zod'
import type { PluginCapabilityKind } from './plugin-capabilities'

export const workflowKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const revision = z.number().int().nonnegative()
const version = revision.min(1)
const limit = z.number().int().min(1).max(100).default(25)
const key = { collection: workflowKey, id: workflowKey }
const feature = z.strictObject({ ...key, revision: version, schema: version, value: z.json() })
export const writeBatch = z
  .array(z.strictObject({ ...key, expectedRevision: revision, schema: version, value: z.json() }))
  .min(1)
  .max(100)
const idempotency = { operationId: workflowKey }
export const lease = z.strictObject({ jobId: z.uuid(), token: z.uuid() })
const checkpoint = z.strictObject({
  lease,
  checkpoint: z.json(),
  status: z.enum(['queued', 'done', 'paused']),
  dueAt: revision.optional()
})
export const jobSchema = z.strictObject({
  jobId: z.uuid(),
  handler: workflowKey,
  version,
  status: z.enum(['queued', 'running', 'paused', 'done', 'cancelled']),
  attempts: revision,
  checkpoint: z.json(),
  dueAt: revision
})
export const issueDraft = z.strictObject({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(8192)
})
export const proposalSchema = z.strictObject({
  ...idempotency,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  draft: issueDraft,
  actor: z.literal('desktop-owner'),
  contract: z.literal('issues.create@1'),
  pluginKey: z.string().max(180),
  projectId: z.string().min(1),
  codeRevision: z.string().min(1),
  workspace: z.string().min(1),
  projectKeys: z.array(z.string()).min(1),
  baseRevision: revision,
  expiresAt: revision,
  status: z.enum(['pending', 'refused', 'uncertain', 'applied']),
  reference: workflowKey.nullable()
})
export type Proposal = z.infer<typeof proposalSchema>
export type PluginJob = z.infer<typeof jobSchema>
export const completionSchema = z.strictObject({
  eventId: workflowKey,
  session: workflowKey,
  projectId: z.string().max(256),
  cursor: workflowKey,
  completedAt: revision
})
export type Completion = z.infer<typeof completionSchema>
const session = z.strictObject({
  session: workflowKey,
  state: z.enum(['running', 'completed', 'unavailable']),
  summary: z.string().max(8192).optional()
})
const page = { cursor: workflowKey.optional(), limit }
function method(
  name: string,
  capability: PluginCapabilityKind,
  mutation: boolean,
  params: z.ZodType,
  result: z.ZodType
) {
  return {
    name,
    capability,
    mutation,
    params,
    result,
    since: '2.0',
    scope: 'host-project' as const,
    panel: false
  }
}
const documentSchema = z
  .record(z.string(), z.json())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 65536,
    'payload_too_large'
  )
export const verifyRequest = z.strictObject({
  consumer: workflowKey,
  projectKey: projectScope,
  name: workflowKey,
  version,
  authority: z.string().regex(/^[a-f0-9]{64}$/)
})
export const requestSchema = z.strictObject({
  pluginKey: workflowKey,
  name: workflowKey,
  version,
  projectKey: projectScope,
  input: documentSchema
})
export const responseSchema = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(false), reason: z.enum(['not_enabled', 'incompatible']) }),
  z.strictObject({ available: z.literal(true), result: documentSchema })
])
export const workflowMethods = [
  method('requests.verify', 'requests:verify', false, verifyRequest, z.boolean()),
  method('requests.send', 'requests:send', true, requestSchema, responseSchema),
  method('projects.catalog', 'projects:read', false, z.strictObject({}), projectCatalog),
  method(
    'profile.directory',
    'profile:own',
    false,
    z.strictObject({}),
    z.strictObject({ path: z.string().min(1), generation: z.string().min(1) })
  ),
  method('records.get', 'records:own', false, z.strictObject(key), feature.nullable()),
  method(
    'records.list',
    'records:own',
    false,
    z.strictObject({ collection: workflowKey, ...page }),
    z.strictObject({ items: z.array(feature).max(100), cursor: workflowKey.nullable() })
  ),
  method(
    'records.commit',
    'records:own',
    true,
    z.strictObject({ writes: writeBatch, lease: lease.optional() }),
    z.strictObject({ revisions: z.array(version).max(100) })
  ),
  method(
    'jobs.enqueue',
    'jobs:own',
    true,
    z.strictObject({
      ...idempotency,
      handler: workflowKey,
      version,
      checkpoint: z.json(),
      dueAt: revision
    }),
    jobSchema
  ),
  method(
    'jobs.verify',
    'jobs:own',
    false,
    z.strictObject({ lease }),
    z.strictObject({ expiresAt: revision })
  ),
  method('jobs.checkpoint', 'jobs:own', true, checkpoint, jobSchema),
  method('jobs.cancel', 'jobs:own', true, z.strictObject({ jobId: z.uuid() }), jobSchema),
  method(
    'agents.completed',
    'agents:read',
    false,
    z.strictObject({ ...page, projectKey: projectScope.optional() }),
    z.strictObject({ items: z.array(completionSchema).max(100), cursor: workflowKey.nullable() })
  ),
  method(
    'agents.inspect',
    'agents:read',
    false,
    z.strictObject({ projectKey: projectScope.optional(), session: workflowKey }),
    session
  ),
  method(
    'agents.start',
    'agents:launch',
    true,
    z.strictObject({
      ...idempotency,
      projectKey: projectScope.optional(),
      lease,
      source: workflowKey,
      prompt: z.string().min(1).max(4096)
    }),
    session
  ),
  method(
    'agents.message',
    'agents:message',
    true,
    z.strictObject({
      ...idempotency,
      projectKey: projectScope.optional(),
      lease,
      session: workflowKey,
      prompt: z.string().min(1).max(4096)
    }),
    session
  ),
  method(
    'issues.list',
    'issues:read',
    false,
    z.strictObject({ limit }),
    z.array(z.strictObject({ id: workflowKey, title: z.string().max(512) })).max(100)
  ),
  method(
    'issues.proposeChange',
    'issues:propose',
    true,
    z.strictObject({ ...idempotency, lease, draft: issueDraft }),
    proposalSchema
  ),
  method(
    'issues.proposal',
    'issues:propose',
    false,
    z.strictObject(idempotency),
    proposalSchema.nullable()
  ),
  method(
    'plugins.call',
    'plugins:call',
    false,
    z.strictObject({ pluginKey: workflowKey, name: workflowKey, version, input: z.json() }),
    z.json()
  )
]
export const workflowCapabilities = {
  'requests:verify': 'Verify the current grant of a plugin requesting an action',
  'requests:send':
    'Send declared requests, including changes, to approved plugins in shared projects',
  'projects:read':
    'Read identities and workspace membership for explicitly granted projects and folders',
  'profile:own':
    'Use persistent private data shared by approved installations and development links of this plugin',
  'records:own': 'Read and write private project records',
  'jobs:own': 'Schedule background work on this host',
  'agents:read':
    'Read completed sessions and inspect this plugin’s sessions in the approved project',
  'agents:launch': 'Start agent reviews in the approved project. Provider charges may apply.',
  'agents:message': 'Send instructions to agent sessions started by this plugin',
  'issues:read': 'List issues for the approved project',
  'issues:propose': 'Submit issue drafts for owner approval',
  'plugins:call': 'Call approved read-only exports of other plugins'
}
