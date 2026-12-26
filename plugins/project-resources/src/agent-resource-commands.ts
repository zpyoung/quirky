import { z } from 'zod'
import {
  DEFAULT_SUGGESTION_TTL_MS,
  MAX_SUGGESTION_TTL_MS,
  coalesceKeyOf,
  digestOfSuggestionPayload,
  suggestionAuthorSchema,
  suggestionPayloadSchema,
  type AgentSuggestion
} from './agent-suggestion'
import {
  agentManifestOf,
  agentPolicySchema,
  agentPolicyScopeKindSchema,
  agentVisibleFieldSchema
} from './agent-policy'
import { manifestOf } from './agent-manifest'

export { manifestOf }
import { providedCommand } from './provided-command'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import {
  expectedRevision,
  id,
  operationId,
  projectKey,
  readCommand,
  writeCommand,
  type Command,
  type Call
} from './scoped-command'
import type { Stores } from './project-stores'
import { RevisionConflict } from './store/revision-conflict'
import { refuseCredentials } from './user-text'
const overrideInput = z.strictObject({
  projectKey,
  operationId,
  scopeKind: agentPolicyScopeKindSchema,
  scopeId: z.string().min(1).max(200),
  policy: agentPolicySchema,
  fields: z.array(agentVisibleFieldSchema).max(2).optional()
})
const clearOverrideInput = z.strictObject({
  projectKey,
  operationId,
  scopeKind: agentPolicyScopeKindSchema,
  scopeId: z.string().min(1).max(200)
})
const manifestInput = z.strictObject({
  projectKey,
  taskId: z.string().min(1).max(200).optional(),
  branch: z.string().min(1).max(200).optional(),
  taskRevision: z.int().nonnegative().optional(),
  budgetBytes: z.int().min(0).max(1_000_000).optional(),
  onlyIds: z.array(id).max(200).optional()
})

function allEntries(call: Call<z.infer<typeof manifestInput>>): ResourceEntry[] {
  const wanted = call.input.onlyIds ? new Set(call.input.onlyIds) : null
  const entries: ResourceEntry[] = []
  let cursor: string | undefined
  do {
    const page = call.resources.list({ limit: 100, cursor })
    entries.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor && entries.length < 1000)
  return wanted ? entries.filter((entry) => wanted.has(entry.id)) : entries
}

const describeSuggestion = (call: Stores, { subjectId }: { subjectId: string }) => ({
  suggestion: call.agentSuggestions.require(subjectId)
})

function checkSources(
  { resources, collections }: Stores,
  payload: z.infer<typeof suggestionPayloadSchema>
) {
  refuseCredentials(payload.purpose, payload.rationale)
  for (const source of payload.sources) {
    const entry = resources.find(source.resourceId)
    if (!entry) {
      throw new ReferenceRefusal('not_found')
    }
    if (entry.revision !== source.revision || entry.binding.revision !== source.bindingRevision) {
      throw new ReferenceRefusal('suggestion_changed')
    }
  }
  if (payload.suggestedCollectionId !== null) {
    collections.require(payload.suggestedCollectionId)
  }
}

/** The review checks every decision makes: right draft, right revision, right payload shown. */
function reviewable(
  call: Stores,
  input: { id: string; expectedRevision: number; digest: string }
): AgentSuggestion {
  const suggestion = call.agentSuggestions.require(input.id)
  if (suggestion.state === 'expired') {
    throw new ReferenceRefusal('suggestion_expired')
  }
  if (suggestion.state !== 'pending') {
    throw new ReferenceRefusal('suggestion_closed')
  }
  if (suggestion.revision !== input.expectedRevision) {
    throw new RevisionConflict(suggestion)
  }
  if (suggestion.digest !== input.digest) {
    throw new ReferenceRefusal('suggestion_changed')
  }
  return suggestion
}

const digestField = z.string().regex(/^[a-f0-9]{64}$/)
const decideInput = z.strictObject({
  projectKey,
  operationId,
  id,
  expectedRevision,
  digest: digestField
})

export const agentResourceCommands: Readonly<Record<string, Command>> = {
  'policies.read': readCommand(z.strictObject({ projectKey }), (call) => ({
    default: call.agentPolicies.default(),
    overrides: call.agentPolicies.overrides()
  })),
  'policies.setDefault': writeCommand(
    'policy-default',
    z.strictObject({ projectKey, operationId, policy: agentPolicySchema }),
    ({ agentPolicies, input }) => {
      agentPolicies.setDefault(input.policy)
      return { subjectId: 'default', outcome: 'default_set' as const }
    },
    (call) => ({ default: call.agentPolicies.default() })
  ),
  'policies.setOverride': writeCommand(
    'policy-override',
    overrideInput,
    ({ agentPolicies, resources, input }) => {
      if (input.scopeKind === 'resource') {
        resources.require(input.scopeId)
      }
      // This plugin cannot verify a branch name, so it never stores a branch override.
      // A caller that can verify one passes it to manifest.read instead.
      if (input.scopeKind === 'branch') {
        throw new ReferenceRefusal('invalid_argument')
      }
      agentPolicies.setOverride(input)
      return { subjectId: `${input.scopeKind}:${input.scopeId}`, outcome: 'policy_set' as const }
    },
    (call) => ({ default: call.agentPolicies.default(), overrides: call.agentPolicies.overrides() })
  ),
  'policies.clearOverride': writeCommand(
    'policy-clear',
    clearOverrideInput,
    ({ agentPolicies, input }) => {
      agentPolicies.clearOverride(input.scopeKind, input.scopeId)
      return {
        subjectId: `${input.scopeKind}:${input.scopeId}`,
        outcome: 'policy_cleared' as const
      }
    },
    (call) => ({ default: call.agentPolicies.default(), overrides: call.agentPolicies.overrides() })
  ),
  'manifest.read': readCommand(manifestInput, (call) => {
    const { input } = call
    const ctx = {
      inputs: call.inputs,
      agentPolicies: call.agentPolicies,
      catalog: call.catalog,
      projectKey: input.projectKey
    }
    const entries = allEntries(call)
    const first = manifestOf(ctx, entries, {
      taskId: input.taskId ?? null,
      branch: input.branch ?? null,
      taskRevision: input.taskRevision ?? null,
      budgetBytes: input.budgetBytes
    })
    // Required inputs are costed with the text they would deliver, so over-budget pauses here.
    const requiredIds = new Set(
      first.items.filter((item) => item.policy === 'required').map((item) => item.resourceId)
    )
    const manifest =
      requiredIds.size === 0
        ? first
        : manifestOf(ctx, entries, {
            includeTextIds: requiredIds,
            taskId: input.taskId ?? null,
            branch: input.branch ?? null,
            taskRevision: input.taskRevision ?? null,
            budgetBytes: input.budgetBytes
          })
    return {
      manifest,
      agentManifest: agentManifestOf(manifest),
      default: call.agentPolicies.default(),
      overrides: call.agentPolicies.overrides()
    }
  }),
  'suggestions.list': readCommand(z.strictObject({ projectKey }), (call) => ({
    items: call.agentSuggestions.list()
  })),
  'suggestions.propose': writeCommand(
    'suggestion-propose',
    z.strictObject({
      projectKey,
      operationId,
      payload: suggestionPayloadSchema,
      author: suggestionAuthorSchema,
      /** Milliseconds from now. Absent uses the default. Never over the maximum. */
      ttlMs: z.int().positive().max(MAX_SUGGESTION_TTL_MS).optional()
    }),
    (call) => {
      const { input, agentSuggestions } = call
      checkSources(call, input.payload)
      const key = coalesceKeyOf(input.projectKey, input.payload)
      const existing = agentSuggestions.coalesced(key)
      if (existing) {
        return { subjectId: existing.id, outcome: 'proposed' as const }
      }
      const created = agentSuggestions.create({
        payload: input.payload,
        digest: digestOfSuggestionPayload(input.payload),
        coalesceKey: key,
        author: input.author,
        expiresAt: Date.now() + (input.ttlMs ?? DEFAULT_SUGGESTION_TTL_MS)
      })
      return { subjectId: created.id, outcome: 'proposed' as const }
    },
    describeSuggestion
  ),
  'suggestions.edit': writeCommand(
    'suggestion-edit',
    z.strictObject({ ...decideInput.shape, payload: suggestionPayloadSchema }),
    (call) => {
      const { input, agentSuggestions } = call
      reviewable(call, input)
      checkSources(call, input.payload)
      const edited = agentSuggestions.revise(input.id, input.expectedRevision, {
        payload: input.payload,
        digest: digestOfSuggestionPayload(input.payload),
        coalesceKey: coalesceKeyOf(input.projectKey, input.payload)
      })
      return { subjectId: edited.id, outcome: 'proposed' as const }
    },
    describeSuggestion
  ),
  'suggestions.accept': writeCommand(
    'suggestion-accept',
    z.strictObject({
      ...decideInput.shape,
      /** The destination collection revision the reviewer was shown, when there is one. */
      collectionRevision: expectedRevision.optional()
    }),
    (call) => {
      const { input, agentSuggestions, caller } = call
      const suggestion = reviewable(call, input)
      checkSources(call, suggestion.payload)
      const { payload } = suggestion
      if (payload.suggestedCollectionId !== null) {
        const collection = call.collections.require(payload.suggestedCollectionId)
        if (
          input.collectionRevision !== undefined &&
          collection.revision !== input.collectionRevision
        ) {
          throw new ReferenceRefusal('suggestion_changed')
        }
        const missing = payload.sources.filter(
          (source) => !call.memberships.among(collection.id, [source.resourceId]).length
        )
        if (missing.length > 0) {
          call.memberships.add(
            collection.id,
            collection.revision,
            missing.map((source) => ({
              resourceId: source.resourceId,
              purpose: payload.purpose,
              label: null,
              note: null
            }))
          )
        }
      }
      if (payload.retain === 'guidance') {
        for (const source of payload.sources) {
          const entry = call.resources.require(source.resourceId)
          call.resources.edit(
            { id: entry.id, expectedRevision: entry.revision },
            {
              guidance: {
                description: payload.purpose,
                assumption: null,
                sourceRevision: entry.binding.sourceRevision,
                author: 'desktop',
                editedAt: Date.now()
              }
            }
          )
        }
      }
      agentSuggestions.decide(suggestion.id, suggestion.revision, {
        state: 'accepted',
        by: caller.subject,
        resultResourceIds: payload.sources.map((source) => source.resourceId)
      })
      return { subjectId: suggestion.id, outcome: 'accepted' as const }
    },
    (call, { subjectId }) => ({
      suggestion: call.agentSuggestions.require(subjectId),
      entries: call.agentSuggestions
        .require(subjectId)
        .resultResourceIds.map((resourceId) => call.resources.find(resourceId))
        .filter((entry) => entry !== null)
    })
  ),
  'suggestions.decline': writeCommand(
    'suggestion-decline',
    decideInput,
    (call) => {
      const suggestion = reviewable(call, call.input)
      call.agentSuggestions.decide(suggestion.id, suggestion.revision, {
        state: 'declined',
        by: call.caller.subject
      })
      return { subjectId: suggestion.id, outcome: 'declined' as const }
    },
    describeSuggestion
  ),
  'suggestions.delete': writeCommand(
    'suggestion-delete',
    z.strictObject({ projectKey, operationId, id, expectedRevision }),
    (call) => {
      const current = call.agentSuggestions.require(call.input.id)
      if (current.state === 'deleted') {
        throw new ReferenceRefusal('suggestion_closed')
      }
      if (current.revision !== call.input.expectedRevision) {
        throw new RevisionConflict(current)
      }
      call.agentSuggestions.decide(current.id, current.revision, {
        state: 'deleted',
        by: call.caller.subject
      })
      return { subjectId: current.id, outcome: 'deleted_suggestion' as const }
    },
    describeSuggestion
  )
}

const provideManifestInput = z.strictObject({
  taskId: z.string().min(1).max(200).optional(),
  branch: z.string().min(1).max(200).optional(),
  taskRevision: z.int().nonnegative().optional(),
  budgetBytes: z.int().min(0).max(1_000_000).optional()
})

/** The owning engine's input record and the human inspector, from one fresh resolution. */
export const agentManifestProvider: Readonly<Record<string, Command>> = {
  'provide.agentManifest': providedCommand(
    { name: 'agentManifest', version: 1, schema: provideManifestInput, forHost: true },
    (call, db) => {
      const { projectKey, input } = call
      const entries: ResourceEntry[] = []
      let cursor: string | undefined
      do {
        const page = call.resources.list({ limit: 100, cursor })
        entries.push(...page.items)
        cursor = page.nextCursor ?? undefined
      } while (cursor && entries.length < 1000)
      const manifest = manifestOf(
        {
          inputs: call.inputs,
          agentPolicies: call.agentPolicies,
          catalog: call.catalog,
          projectKey
        },
        entries,
        {
          taskId: input.taskId ?? null,
          branch: input.branch ?? null,
          taskRevision: input.taskRevision ?? null,
          budgetBytes: input.budgetBytes
        }
      )
      void db
      return {
        manifest,
        agentManifest: agentManifestOf(manifest),
        checkedAt: Date.now()
      }
    }
  )
}
