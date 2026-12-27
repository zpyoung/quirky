import { z } from 'zod'
import { operationId, performOnce, projectKey, refusalOf, type Command } from './scoped-command'
import { ReferenceRefusal } from './reference-refusal'
import { openedStore, requireApproved, storesOf, type Stores } from './project-stores'
import {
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

/** The catalog `quirky plugin call` lists: one proposal tool, and no way to decide. */
const suggestionToolsCatalog = {
  skill: {
    name: 'project-resources-suggestions',
    instructions:
      'Propose that a saved project resource be kept for review. A proposal changes nothing: a person accepts, edits, declines or deletes it in Project Resources. Send the same operationId again when an answer got lost.'
  },
  tools: [
    {
      name: 'propose_resource',
      description:
        'Propose retaining a saved resource for owner review, with the source revisions you saw, a purpose, a rationale and what accepting should retain.',
      inputSchema: (() => {
        const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(proposeToolInput, {
          io: 'input'
        })
        return inputSchema
      })()
    }
  ]
}

/** The agent tools for suggestions: list the catalog, or call `propose_resource` once per operation. */
export function suggestionsToolsCommand(propose: ProposeSuggestion): Command {
  return async (context, raw, checkGeneration) => {
    const parsed = toolRequestSchema.safeParse(raw)
    if (!parsed.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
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
      // SAFETY: the host tools contract parses the catalog bare, unlike CommandResult answers.
      return suggestionToolsCatalog as never
    }
    if (request.name !== 'propose_resource') {
      throw new Error('scope_denied')
    }
    const input = proposeToolInput.safeParse(request.input)
    if (!input.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
    }
    try {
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
          return performOnce(
            call,
            'suggestion-tool-propose',
            input.data,
            () =>
              propose(
                call,
                request.projectKey,
                input.data.payload,
                { kind: 'agent', name: caller.subject },
                input.data.ttlMs
              ),
            (receipt) => ({ suggestion: call.agentSuggestions.require(receipt.subjectId) })
          )
        }
      )
      return { ok: true, value }
    } catch (error) {
      return refusalOf(error)
    }
  }
}
