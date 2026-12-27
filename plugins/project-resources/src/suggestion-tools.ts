import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { operationId, performOnce, projectKey } from './scoped-command'
import { ReferenceRefusal } from './reference-refusal'
import { inTransaction } from './store/resources-db'
import { RevisionConflict } from './store/revision-conflict'
import { openedStore, requireApproved, storesOf, type Stores } from './project-stores'
import { manifestOf } from './agent-manifest'
import { agentHandleOf, resolveAgentPolicy, type EffectiveManifest } from './agent-policy'
import { holdsCredential } from './address-credentials'
import { titleFor } from './start-prompt'
import type { ResourceContext } from './approved-projects'
import {
  coalesceKeyOf,
  MAX_SUGGESTION_TTL_MS,
  suggestionPayloadSchema,
  type SuggestionAuthor,
  type SuggestionPayload
} from './agent-suggestion'
import type { Receipt } from './store/operation-receipts'

/** Records one proposal draft. The tools command never decides one. */
export type ProposeSuggestion = (
  call: Stores,
  projectKey: string,
  payload: SuggestionPayload,
  author: SuggestionAuthor,
  ttlMs: number | undefined
) => Receipt

const toolRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('list'), projectKey }),
  z.strictObject({
    method: z.literal('call'),
    projectKey,
    name: z.string().min(1).max(64),
    input: z.record(z.string(), z.unknown())
  })
])

const proposeToolInput = z.strictObject({
  operationId,
  payload: suggestionPayloadSchema,
  ttlMs: z.int().positive().max(MAX_SUGGESTION_TTL_MS).optional()
})

const searchToolInput = z.strictObject({
  query: z.string().trim().max(200),
  limit: z.int().min(1).max(12).default(12)
})

const readToolInput = z.strictObject({
  id: z.string().min(1).max(100),
  revision: z.int().positive(),
  handle: z.string().min(1).max(200)
})

const jsonSchemaOf = (
  schema: typeof proposeToolInput | typeof searchToolInput | typeof readToolInput
) => {
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' })
  return inputSchema
}

/**
 * The proposing principal, from the host-verified invocation only. Every draft from this
 * tool path stays `kind: 'agent'`: that field is the tool-origin classification the strict
 * review checks key on, never an identity claim. Who the principal actually was travels
 * separately in `via`: a desktop caller, a host-verified source agent, or the authenticated
 * local-runtime subject (which names the runtime, not an agent). Ownership needs the same
 * principal name and attribution, except that a draft recorded before attribution existed
 * still replays to its owner by name alone.
 */
const authorOf = (caller: Invocation): SuggestionAuthor => {
  if (caller.kind === 'desktop') {
    return { kind: 'agent', name: caller.subject, via: 'desktop' }
  }
  if (caller.source) {
    return { kind: 'agent', name: caller.source.agent, via: 'verified-agent' }
  }
  return { kind: 'agent', name: caller.subject, via: 'local-runtime' }
}

const samePrincipal = (stored: SuggestionAuthor, derived: SuggestionAuthor): boolean =>
  stored.name === derived.name && (stored.via === undefined || stored.via === derived.via)

/** One refusal shape for every source problem, so answers are no oracle for what exists. */
const genericRefusal = () => ({
  ok: false as const,
  code: 'invalid_argument',
  message: 'The request could not be completed.'
})

const MAX_READ_BYTES = 32_768

/** The catalog `quirky plugin call` lists: propose, search and read. Nothing here decides. */
const suggestionToolsCatalog = {
  skill: {
    name: 'project-resources',
    instructions:
      'Work with saved project resources you may see. propose_resource drafts a retention suggestion for owner review; nothing is retained until a person accepts it. search_resources finds readable resources by their words; read_resource reads one fresh at the revision search showed. Send the same operationId again when an answer got lost.'
  },
  tools: [
    {
      name: 'propose_resource',
      description:
        'Propose retaining a saved resource for owner review, with the source revisions you saw, a purpose, a rationale and what accepting should retain.',
      inputSchema: jsonSchemaOf(proposeToolInput)
    },
    {
      name: 'search_resources',
      description:
        'Find resources you may read, by words in their consented title. Returns handles and revisions, never text.',
      inputSchema: jsonSchemaOf(searchToolInput)
    },
    {
      name: 'read_resource',
      description:
        'Read one resource at the revision and handle search showed. Returns only the title or guidance its policy consented to show, as data, after a fresh check.',
      inputSchema: jsonSchemaOf(readToolInput)
    }
  ]
}

/**
 * Tools callers carry no trusted task or branch, so any task- or branch-scoped override
 * may narrow what this resolution shows. Where one exists, fail closed instead of
 * inferring a scope the caller never proved.
 */
function hasScopedOverrides(call: Stores): boolean {
  return call.agentPolicies.overrides().some((one) => one.scopeKind !== 'resource')
}

/** Every source and the destination must be agent-visible at the shown revisions, right now. */
function requireAgentVisible(call: Stores, payload: SuggestionPayload) {
  if (hasScopedOverrides(call)) {
    throw new ReferenceRefusal('invalid_argument')
  }
  for (const source of payload.sources) {
    const entry = call.resources.find(source.resourceId)
    if (
      !entry ||
      entry.visibility !== 'agents' ||
      entry.revision !== source.revision ||
      entry.binding.revision !== source.bindingRevision
    ) {
      throw new ReferenceRefusal('invalid_argument')
    }
    const resolved = resolveAgentPolicy({
      visibility: entry.visibility,
      defaultPolicy: call.agentPolicies.default(),
      overrides: call.agentPolicies.overrides(),
      resourceId: entry.id
    })
    if (resolved.policy === 'human-only') {
      throw new ReferenceRefusal('invalid_argument')
    }
  }
  if (payload.suggestedCollectionId !== null) {
    try {
      call.collections.require(payload.suggestedCollectionId)
    } catch {
      throw new ReferenceRefusal('invalid_argument')
    }
  }
}

/** Items an agent may discover or read, resolved against the policies in force now. */
function readableItems(manifest: EffectiveManifest) {
  return manifest.items.filter(
    (item) =>
      (item.policy === 'on-demand' || item.policy === 'reference') &&
      item.disposition !== 'unresolved' &&
      item.disposition !== 'excluded' &&
      item.disposition !== 'evidence'
  )
}

type SearchHit = {
  id: string
  handle?: string
  policy: string
  revision: number
  bindingRevision: number
  readCostBytes: number
  title?: string
}

const SEARCH_PAGE = 100
const SEARCH_MAX_PAGES = 20

function searchResources(
  call: Stores,
  catalog: ProjectCatalog,
  projectKey: string,
  query: string,
  limit: number
) {
  if (hasScopedOverrides(call)) {
    return { hits: [] as SearchHit[] }
  }
  const ctx = { inputs: call.inputs, agentPolicies: call.agentPolicies, catalog, projectKey }
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hits: SearchHit[] = []
  const seen = new Set()
  let cursor: string | undefined
  let pages = 0
  while (pages !== SEARCH_MAX_PAGES) {
    pages += 1
    const page = call.resources.list({ limit: SEARCH_PAGE, cursor })
    const byId = new Map(page.items.map((entry) => [entry.id, entry]))
    for (const item of readableItems(manifestOf(ctx, page.items))) {
      if (hits.length >= limit) {
        return { hits }
      }
      const entry = byId.get(item.resourceId)
      if (!entry) {
        continue
      }
      const title =
        item.fields === undefined || item.fields.includes('title') ? titleFor(entry, false) : null
      if (title !== null && holdsCredential(title)) {
        continue
      }
      if (
        terms.length > 0 &&
        (title === null || !terms.every((term) => title.toLowerCase().includes(term)))
      ) {
        continue
      }
      hits.push({
        id: item.resourceId,
        ...(item.handle ? { handle: item.handle } : {}),
        policy: item.policy,
        revision: item.revision,
        bindingRevision: item.bindingRevision,
        readCostBytes: item.readCostBytes,
        ...(title ? { title } : {})
      })
    }
    if (hits.length >= limit || !page.nextCursor) {
      break
    }
    if (seen.has(page.nextCursor)) {
      throw new ReferenceRefusal('invalid_argument')
    }
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
  return { hits }
}

/** Each offered string alone: consented by the caller, non-secret, inside one total budget. */
function offeredStrings(title: string | null, guidance: string | null) {
  const offered: { title?: string; guidance?: string } = {}
  let total = 0
  const offer = (key: 'title' | 'guidance', value: string | null) => {
    if (value === null || holdsCredential(value)) {
      return
    }
    const bytes = Buffer.byteLength(value, 'utf8')
    if (total + bytes > MAX_READ_BYTES) {
      return
    }
    total += bytes
    offered[key] = value
  }
  offer('title', title)
  offer('guidance', guidance)
  return offered
}

function readResource(
  call: Stores,
  catalog: ProjectCatalog,
  projectKey: string,
  id: string,
  revision: number,
  handle: string
) {
  if (hasScopedOverrides(call)) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const entry = call.resources.find(id)
  if (!entry) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const manifest = manifestOf(
    { inputs: call.inputs, agentPolicies: call.agentPolicies, catalog, projectKey },
    [entry]
  )
  const item = readableItems(manifest).find(
    (one) => one.resourceId === id && one.revision === revision
  )
  if (!item) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const expected = agentHandleOf({
    resourceId: item.resourceId,
    bindingRevision: item.bindingRevision,
    policyRevision: item.policyRevision,
    fields: item.fields
  })
  if (!item.handle || item.handle !== handle || expected !== handle) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const fields = item.fields
  const title = fields === undefined || fields.includes('title') ? titleFor(entry, false) : null
  const guidance = fields?.includes('guidance') ? (entry.guidance?.description ?? null) : null
  const offered = offeredStrings(title, guidance)
  if (!offered.title && !offered.guidance) {
    throw new ReferenceRefusal('invalid_argument')
  }
  return {
    id: item.resourceId,
    policy: item.policy,
    revision: item.revision,
    bindingRevision: item.bindingRevision,
    instructionAuthority: 'none' as const,
    handle,
    readCostBytes: Object.values(offered).reduce(
      (total, part) => total + Buffer.byteLength(part, 'utf8'),
      0
    ),
    ...offered
  }
}

/** The agent tools: propose once per operation, search and read with fresh resolution. */
export function suggestionsToolsCommand(propose: ProposeSuggestion) {
  return async (context: ResourceContext, raw: unknown, checkGeneration: () => void) => {
    const parsed = toolRequestSchema.safeParse(raw)
    if (!parsed.success) {
      return genericRefusal()
    }
    const request = parsed.data
    const { invocation: caller } = context
    if (
      !caller ||
      (caller.kind !== 'desktop' && caller.kind !== 'local-cli') ||
      caller.projectKeys.length !== 1 ||
      caller.projectKeys[0] !== request.projectKey
    ) {
      throw new Error('scope_denied')
    }
    if (request.method === 'list') {
      return suggestionToolsCatalog
    }
    try {
      if (request.name === 'propose_resource') {
        const input = proposeToolInput.safeParse(request.input)
        if (!input.success) {
          return genericRefusal()
        }
        const value = await openedStore(
          context,
          checkGeneration,
          requireApproved(request.projectKey),
          (db) => {
            const stores = storesOf(db, request.projectKey)
            const call = {
              ...stores,
              db,
              caller,
              projectKey: request.projectKey,
              input: input.data
            }
            const author = authorOf(caller)
            const ownDraft = (receipt: Receipt) => {
              const draft = call.agentSuggestions.require(receipt.subjectId)
              if (!samePrincipal(draft.author, author)) {
                throw new ReferenceRefusal('invalid_argument')
              }
            }
            return performOnce(
              call,
              'suggestion-tool-propose',
              input.data,
              () => {
                requireAgentVisible(call, input.data.payload)
                const existing = call.agentSuggestions.coalesced(
                  coalesceKeyOf(request.projectKey, input.data.payload)
                )
                if (existing && !samePrincipal(existing.author, author)) {
                  throw new ReferenceRefusal('invalid_argument')
                }
                return propose(
                  call,
                  request.projectKey,
                  input.data.payload,
                  author,
                  input.data.ttlMs
                )
              },
              (receipt) => {
                requireAgentVisible(call, input.data.payload)
                ownDraft(receipt)
                return { suggestionId: receipt.subjectId, outcome: receipt.outcome }
              }
            )
          }
        )
        return { ok: true as const, value }
      }
      if (request.name === 'search_resources') {
        const input = searchToolInput.safeParse(request.input)
        if (!input.success) {
          return genericRefusal()
        }
        const value = await openedStore(
          context,
          checkGeneration,
          requireApproved(request.projectKey),
          (db, catalog) => {
            const stores = storesOf(db, request.projectKey)
            return inTransaction(
              db,
              () =>
                searchResources(
                  stores,
                  catalog,
                  request.projectKey,
                  input.data.query,
                  input.data.limit
                ),
              'DEFERRED'
            )
          }
        )
        return { ok: true as const, value }
      }
      if (request.name === 'read_resource') {
        const input = readToolInput.safeParse(request.input)
        if (!input.success) {
          return genericRefusal()
        }
        const value = await openedStore(
          context,
          checkGeneration,
          requireApproved(request.projectKey),
          (db, catalog) => {
            const stores = storesOf(db, request.projectKey)
            return inTransaction(
              db,
              () =>
                readResource(
                  stores,
                  catalog,
                  request.projectKey,
                  input.data.id,
                  input.data.revision,
                  input.data.handle
                ),
              'DEFERRED'
            )
          }
        )
        return { ok: true as const, value }
      }
      return genericRefusal()
    } catch (error) {
      if (error instanceof ReferenceRefusal || error instanceof RevisionConflict) {
        return genericRefusal()
      }
      throw error
    }
  }
}
