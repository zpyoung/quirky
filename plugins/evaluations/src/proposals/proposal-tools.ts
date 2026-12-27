import type { Invocation } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { openDatasets, type DatasetContext } from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { VaultUnavailable } from '../dataset/evaluator-vault'
import { canonicalDigest } from '../evidence/canonical-digest'
import { sha256Schema, tokenSchema, type Actor } from '../evidence/evidence-records'
import { recordedStore, type RecordedStore } from '../experiments/attempt-recording'
import { ProviderUnavailable } from '../pipeline-run-client'
import type { SectionCommand } from '../section-commands'
import type { EvaluationsDb } from '../store/evaluations-db'
import { changeIdeaSchema } from './change-idea'
import { draftFromFinding } from './draft-host'
import { FINDINGS_SHOWN } from './improvement-reads'
import { scopedSnapshot } from './scoped-snapshot'
import { lineageIdsFor } from './trace-lineage'
import {
  feedbackQuerySchema,
  findingQuerySchema,
  listFeedback,
  listFindings
} from './proposal-agent-views'

const INSTRUCTIONS = `Read findings first. Only a finding with the status "supported" can get a draft.
A finding shows a link between a pattern and failed work, not a proven cause.
A draft changes nothing. Only a person can approve, start, dismiss or use one, in the Improvements tab of Evaluations. Don't ask for that here.
Send the same operationId again when an answer got lost.`

type ToolScope = {
  context: DatasetContext
  db: EvaluationsDb
  store: RecordedStore
  source: Invocation['source']
}

class ToolRefusal extends Error {}

/** The host names the agent, so a request can't claim another author. It is never a person. */
function authorOf({ source }: ToolScope): Actor {
  if (!source) {
    throw new ToolRefusal('agent_not_verified')
  }
  const { agent, session, workspace } = source
  return {
    kind: 'agent',
    id: `${agent.slice(0, 64)}:${canonicalDigest('proposer', [agent, session, workspace])}`
  }
}

function tool<Schema extends z.ZodObject>(
  name: string,
  description: string,
  schema: Schema,
  run: (scope: ToolScope, input: z.infer<Schema>) => unknown
) {
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' })
  return {
    info: { name, description, inputSchema },
    call: async (scope: ToolScope, input: unknown) => run(scope, schema.parse(input))
  }
}

const limit = z.number().int().min(1).max(FINDINGS_SHOWN).default(FINDINGS_SHOWN)

/** Nothing here submits, approves, starts or dismisses anything, whoever calls. */
const TOOLS = [
  tool(
    'evaluations_findings',
    'List patterns that Evaluations found in finished work, with the issues for and against each and why one is not confirmed.',
    findingQuerySchema.extend({ limit }),
    ({ store: { records, projectKey } }, query) => listFindings(records, projectKey, query)
  ),
  tool(
    'evaluations_feedback',
    'Say how far earlier drafts got. Results that a proposer may not see are left out.',
    feedbackQuerySchema,
    ({ store: { records, projectKey } }, query) => listFeedback(records, projectKey, query)
  ),
  tool(
    'evaluations_draft',
    'Draft a change for a supported finding. "objective" describes what a search may change, and the environment and model that every attempt uses. "product-code" is the text of an issue. "direct" is refused, because Quirky can’t check exact changes.',
    changeIdeaSchema.extend({ operationId: tokenSchema, findingId: sha256Schema }),
    async (scope, { operationId, findingId, ...idea }) => {
      const { context, db, store } = scope
      const proposer = authorOf(scope)
      const observed = scopedSnapshot(
        db,
        store.projectKey,
        Date.now(),
        lineageIdsFor(store.datasets)
      )
      const request = { operationId, findingId, idea }
      return draftFromFinding(context, store, request, { proposer, observed })
    }
  )
]

const projectKey = z.string().min(1)
const requestSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('list'), projectKey }),
  z.strictObject({
    method: z.literal('call'),
    projectKey,
    name: z.string(),
    input: z.record(z.string(), z.unknown())
  })
])

const failure = (code: string, message: string) => ({ ok: false, code, message })

/** A reason that the agent can act on. Anything else is an error. */
function explain(error: unknown) {
  if (error instanceof z.ZodError) {
    return failure('invalid_argument', z.prettifyError(error).slice(0, 2000))
  }
  if (error instanceof ToolRefusal) {
    return failure(error.message, 'Only an agent that Quirky started in this project can draft.')
  }
  if (error instanceof DatasetProblem) {
    return failure(error.reason, error.detail ?? error.reason)
  }
  if (error instanceof VaultUnavailable) {
    return failure('vault_unavailable', 'This computer can’t read what Evaluations stored.')
  }
  if (error instanceof ProviderUnavailable) {
    return failure(`pipelines_${error.problem}`, 'Pipelines can’t be read right now.')
  }
  throw error
}

export const runProposalTools: SectionCommand = async (context, rawInput, withProjectDb) => {
  const request = requestSchema.parse(rawInput)
  const { invocation } = context
  if (
    !invocation ||
    !['desktop', 'local-cli'].includes(invocation.kind) ||
    invocation.projectKeys.length !== 1 ||
    invocation.projectKeys[0] !== request.projectKey
  ) {
    throw new Error('scope_denied')
  }
  if (request.method === 'list') {
    return {
      skill: { name: 'evaluations-improvements', instructions: INSTRUCTIONS },
      tools: TOOLS.map(({ info }) => info)
    }
  }
  const chosen = TOOLS.find(({ info }) => info.name === request.name)
  if (!chosen) {
    throw new Error('scope_denied')
  }
  return withProjectDb(request.projectKey, async (db) => {
    try {
      const store = recordedStore(await openDatasets(context, db, request.projectKey))
      const scope = { context, db, store, source: invocation.source }
      return { ok: true, value: await chosen.call(scope, request.input) }
    } catch (error) {
      return explain(error)
    }
  })
}
