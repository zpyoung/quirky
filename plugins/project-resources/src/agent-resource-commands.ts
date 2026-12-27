import { z } from 'zod'
import {
  ALL_AGENT_FIELDS,
  DEFAULT_SUGGESTION_TTL_MS,
  MAX_SUGGESTION_TTL_MS,
  coalesceKeyOf,
  digestOfSuggestionPayload,
  suggestionAuthorSchema,
  suggestionPayloadSchema,
  suggestionRetainSchema,
  type AgentSuggestion,
  type SuggestionAuthor,
  type SuggestionPayload
} from './agent-suggestion'
import { capturedSource, confirmCapture } from './captured-source'
import {
  agentManifestOf,
  agentPolicySchema,
  agentPolicyScopeKindSchema,
  agentVisibleFieldSchema,
  resolveAgentPolicy
} from './agent-policy'
import {
  allEntriesOf,
  manifestOf,
  manifestWithRequiredText,
  normalizeBranch,
  trustedScopeOf,
  verifiedBranchesOf
} from './agent-manifest'

export { manifestOf }
import { providedCommand } from './provided-command'
import { ReferenceRefusal } from './reference-refusal'
import {
  expectedRevision,
  id,
  operationId,
  projectKey,
  preparedWriteCommand,
  readCommand,
  writeCommand,
  type Command
} from './scoped-command'
import type { Stores } from './project-stores'
import { RevisionConflict } from './store/revision-conflict'
import type { Receipt } from './store/operation-receipts'
import { knowledgeCopyText } from './suggestion-copy'
import { descriptionSchema, purposeSchema, refuseCredentials } from './user-text'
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
  /** A catalog-verified workspace. Its branch and task scope are resolved from the catalog. */
  workspaceId: z.string().min(1).max(4110).optional(),
  taskRevision: z.int().nonnegative().optional(),
  budgetBytes: z.int().min(0).max(1_000_000).optional(),
  onlyIds: z.array(id).max(200).optional()
})

const describeSuggestion = (call: Stores, { subjectId }: { subjectId: string }) => ({
  suggestion: call.agentSuggestions.require(subjectId)
})

function checkSources(
  { resources, collections, agentPolicies }: Stores,
  agentAuthored: boolean,
  payload: z.infer<typeof suggestionPayloadSchema>
) {
  refuseCredentials(payload.purpose, payload.rationale)
  const overrides = agentAuthored ? agentPolicies.overrides() : null
  if (overrides?.some((one) => one.scopeKind !== 'resource')) {
    throw new ReferenceRefusal('suggestion_changed')
  }
  for (const source of payload.sources) {
    const entry = resources.find(source.resourceId)
    if (!entry) {
      throw new ReferenceRefusal('not_found')
    }
    if (entry.revision !== source.revision || entry.binding.revision !== source.bindingRevision) {
      throw new ReferenceRefusal('suggestion_changed')
    }
    if (agentAuthored && entry.visibility !== 'agents') {
      throw new ReferenceRefusal('people_only')
    }
    if (agentAuthored) {
      const resolved = resolveAgentPolicy({
        visibility: entry.visibility,
        defaultPolicy: agentPolicies.default(),
        overrides: overrides ?? [],
        resourceId: entry.id
      })
      if (resolved.policy === 'human-only') {
        throw new ReferenceRefusal('suggestion_changed')
      }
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
  if (suggestion.revision !== input.expectedRevision) {
    throw new RevisionConflict(suggestion)
  }
  if (suggestion.state !== 'pending') {
    throw new ReferenceRefusal('suggestion_closed')
  }
  if (suggestion.digest !== input.digest) {
    throw new ReferenceRefusal('suggestion_changed')
  }
  return suggestion
}

/**
 * The proposing principal is the verified caller subject, never a name a caller chose. The
 * kind stays the caller's classification (this command is desktop-only, and an agent kind
 * only ever tightens review), but it can never assert a different source: the recorded
 * identity is always the authenticated subject.
 */
function principalAuthor(subject: string, author: SuggestionAuthor): SuggestionAuthor {
  return { kind: author.kind, name: subject }
}

/** Coalesces onto an open or declined draft, or creates the one draft for this proposal. */
export function applyProposal(
  call: Stores,
  projectKey: string,
  payload: SuggestionPayload,
  author: SuggestionAuthor,
  ttlMs?: number
): Receipt {
  checkSources(call, author.kind === 'agent', payload)
  const key = coalesceKeyOf(projectKey, payload)
  const existing = call.agentSuggestions.coalesced(key)
  if (existing) {
    return { subjectId: existing.id, outcome: 'proposed' }
  }
  const created = call.agentSuggestions.create({
    payload,
    digest: digestOfSuggestionPayload(payload),
    coalesceKey: key,
    author,
    expiresAt: Date.now() + (ttlMs ?? DEFAULT_SUGGESTION_TTL_MS)
  })
  return { subjectId: created.id, outcome: 'proposed' }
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
    (call) => {
      const { agentPolicies, resources, input, catalog } = call
      const key = input.projectKey
      if (input.scopeKind === 'resource') {
        resources.require(input.scopeId)
      }
      if (input.scopeKind === 'branch') {
        const branches = verifiedBranchesOf({
          inputs: call.inputs,
          agentPolicies,
          catalog,
          projectKey: key
        })
        if (!branches.has(normalizeBranch(input.scopeId))) {
          throw new ReferenceRefusal('invalid_argument')
        }
        input.scopeId = normalizeBranch(input.scopeId)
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
    const scope = trustedScopeOf(ctx, input.workspaceId)
    const manifest = manifestWithRequiredText(ctx, allEntriesOf(call.resources, input.onlyIds), {
      ...scope,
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
    (call) =>
      applyProposal(
        call,
        call.input.projectKey,
        call.input.payload,
        principalAuthor(call.caller.subject, call.input.author),
        call.input.ttlMs
      ),
    describeSuggestion
  ),
  'suggestions.proposeFromCapture': preparedWriteCommand(
    'suggestion-capture',
    z.strictObject({
      projectKey,
      operationId,
      captureId: z.uuid(),
      purpose: purposeSchema,
      suggestedCollectionId: id.nullable(),
      rationale: descriptionSchema,
      retain: suggestionRetainSchema,
      fields: z.array(agentVisibleFieldSchema).max(4).optional(),
      ttlMs: z.int().positive().max(MAX_SUGGESTION_TTL_MS).optional()
    }),
    confirmCapture,
    (call) => {
      const { input, prepared, resources, caller } = call
      if (prepared instanceof ReferenceRefusal) {
        throw prepared
      }
      refuseCredentials(input.purpose, input.rationale)
      const { source } = capturedSource(
        prepared,
        { title: prepared.draft.title, keepText: false },
        call.catalog,
        input.projectKey
      )
      const existingId = resources.idOf(source)
      if (!existingId) {
        throw new ReferenceRefusal('not_found')
      }
      const entry = resources.require(existingId)
      return applyProposal(
        call,
        input.projectKey,
        {
          sources: [
            {
              resourceId: entry.id,
              revision: entry.revision,
              bindingRevision: entry.binding.revision,
              ...(input.fields ? { fields: input.fields } : {})
            }
          ],
          purpose: input.purpose,
          suggestedCollectionId: input.suggestedCollectionId,
          rationale: input.rationale,
          retain: input.retain
        },
        { kind: 'agent', name: caller.subject, via: 'desktop' },
        input.ttlMs
      )
    },
    describeSuggestion
  ),
  'suggestions.edit': writeCommand(
    'suggestion-edit',
    z.strictObject({ ...decideInput.shape, payload: suggestionPayloadSchema }),
    (call) => {
      const { input, agentSuggestions } = call
      const draft = reviewable(call, input)
      checkSources(call, draft.author.kind === 'agent', input.payload)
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
      checkSources(call, suggestion.author.kind === 'agent', suggestion.payload)
      const { payload } = suggestion
      // Field consent binds like the payload: if what an agent may be shown changed since
      // the proposal, or guidance was never consented to, acceptance refuses whole.
      const decided = call.agentPolicies.default()
      const overrides = call.agentPolicies.overrides()
      for (const source of payload.sources) {
        const entry = call.resources.require(source.resourceId)
        const consented = source.fields ?? ALL_AGENT_FIELDS
        const resolved = resolveAgentPolicy({
          visibility: entry.visibility,
          defaultPolicy: decided,
          overrides,
          resourceId: entry.id
        })
        // An agent's draft may only be retained while its sources stay agent-visible.
        if (
          suggestion.author.kind === 'agent' &&
          (entry.visibility !== 'agents' ||
            resolved.policy === 'human-only' ||
            overrides.some((one) => one.scopeKind !== 'resource'))
        ) {
          throw new ReferenceRefusal('suggestion_changed')
        }
        // Consent declared by a policy must still match exactly. Summary (the collection
        // purpose) and question (the guidance note) are consented separately from the
        // source fields, and only an explicit proposal field list can narrow them.
        if (
          resolved.fields &&
          (consented.length !== resolved.fields.length ||
            !consented.every((field) => resolved.fields?.includes(field)))
        ) {
          throw new ReferenceRefusal('suggestion_changed')
        }
        if (payload.retain === 'guidance' && source.fields && !source.fields.includes('guidance')) {
          throw new ReferenceRefusal('suggestion_changed')
        }
        if (
          payload.suggestedCollectionId !== null &&
          source.fields &&
          !source.fields.includes('summary')
        ) {
          throw new ReferenceRefusal('suggestion_changed')
        }
      }
      if (payload.suggestedCollectionId !== null) {
        const collection = call.collections.require(payload.suggestedCollectionId)
        if (
          input.collectionRevision === undefined ||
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
  ),
  'suggestions.knowledgeCopy': writeCommand(
    'suggestion-knowledge-copy',
    z.strictObject({ ...decideInput.shape }),
    (call) => {
      knowledgeCopyText(call, call.input)
      return { subjectId: call.input.id, outcome: 'copied' as const }
    },
    (call) => ({ text: knowledgeCopyText(call, call.input) })
  )
}

const provideManifestInput = z.strictObject({
  /** The chat's verified workspace place. Branch resolves from the catalog. */
  workspaceId: z.string().min(1).max(4110).optional(),
  /** The launcher's own task identity for this chat. Never a workspace. */
  taskId: z.string().min(1).max(200).optional()
})

/** The owning engine's input record and the human inspector, from one fresh resolution. */
export const agentManifestProvider: Readonly<Record<string, Command>> = {
  'provide.agentManifest': providedCommand(
    { name: 'agentManifest', version: 1, schema: provideManifestInput, forHost: true },
    (call, db) => {
      const { projectKey, input } = call
      const ctx = {
        inputs: call.inputs,
        agentPolicies: call.agentPolicies,
        catalog: call.catalog,
        projectKey
      }
      const scope = trustedScopeOf(ctx, input.workspaceId, input.taskId)
      const manifest = manifestWithRequiredText(ctx, allEntriesOf(call.resources), scope)
      void db
      return {
        manifest,
        agentManifest: agentManifestOf(manifest),
        checkedAt: Date.now()
      }
    }
  )
}
