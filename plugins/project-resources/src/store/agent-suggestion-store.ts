import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  SUGGESTION_VERSION,
  acceptedSourceSchema,
  agentSuggestionSchema,
  effectiveSuggestionState,
  suggestionAuthorSchema,
  suggestionPayloadSchema,
  type AcceptedSource,
  type AgentSuggestion,
  type SuggestionPayload
} from '../agent-suggestion'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import type { StoreScope } from './resources-db'
import { RevisionConflict } from './revision-conflict'

const rowSchema = z.object({
  id: z.string(),
  state: z.enum(['pending', 'accepted', 'declined', 'expired', 'deleted']),
  payload_json: z.string(),
  digest: z.string(),
  author_json: z.string(),
  expires_at: z.number(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number(),
  decided_at: z.number().nullable(),
  decided_by: z.string().nullable(),
  result_json: z.string(),
  accepted_sources_json: z.string().nullable()
})

function readRow(row: unknown, projectKey: string, now: number): AgentSuggestion {
  const parsed = rowSchema.parse(row)
  const suggestion = agentSuggestionSchema.parse({
    version: SUGGESTION_VERSION,
    id: parsed.id,
    projectKey,
    state: parsed.state,
    payload: suggestionPayloadSchema.parse(JSON.parse(parsed.payload_json)),
    digest: parsed.digest,
    author: suggestionAuthorSchema.parse(JSON.parse(parsed.author_json)),
    expiresAt: parsed.expires_at,
    revision: parsed.revision,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
    decidedAt: parsed.decided_at,
    decidedBy: parsed.decided_by,
    resultResourceIds: z.array(z.string()).parse(JSON.parse(parsed.result_json)),
    ...(parsed.accepted_sources_json === null
      ? {}
      : {
          acceptedSources: z
            .array(acceptedSourceSchema)
            .parse(JSON.parse(parsed.accepted_sources_json))
        })
  })
  return { ...suggestion, state: effectiveSuggestionState(suggestion, now) }
}

const COLUMNS = `id, state, payload_json, digest, author_json, expires_at, revision,
  created_at, updated_at, decided_at, decided_by, result_json, accepted_sources_json`

/** Drafts stay apart from the catalog. Only an accepted suggestion changes a resource. */
export class AgentSuggestionStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  list(): AgentSuggestion[] {
    this.expireDue()
    const rows = this.scope.db
      .prepare(
        `SELECT ${COLUMNS} FROM agent_suggestions
         WHERE host_id = ? AND project_key = ? ORDER BY created_at DESC, id DESC LIMIT 200`
      )
      .all(OWNING_HOST, this.scope.projectKey)
    return rows.map((row) => readRow(row, this.scope.projectKey, this.scope.now()))
  }

  find(id: string): AgentSuggestion | null {
    this.expireDue()
    const row = this.scope.db
      .prepare(
        `SELECT ${COLUMNS} FROM agent_suggestions
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .get(OWNING_HOST, this.scope.projectKey, id)
    return row ? readRow(row, this.scope.projectKey, this.scope.now()) : null
  }

  require(id: string): AgentSuggestion {
    const found = this.find(id)
    if (!found) {
      throw new ReferenceRefusal('not_found')
    }
    return found
  }

  /** The open or declined draft for one coalesce key, if a repeat was already proposed. */
  coalesced(coalesceKey: string): AgentSuggestion | null {
    this.expireDue()
    const row = this.scope.db
      .prepare(
        `SELECT ${COLUMNS} FROM agent_suggestions
         WHERE host_id = ? AND project_key = ? AND coalesce_key = ?
           AND state IN ('pending', 'declined')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(OWNING_HOST, this.scope.projectKey, coalesceKey)
    return row ? readRow(row, this.scope.projectKey, this.scope.now()) : null
  }

  create(input: {
    payload: SuggestionPayload
    digest: string
    coalesceKey: string
    author: AgentSuggestion['author']
    expiresAt: number
  }): AgentSuggestion {
    const { db, projectKey, now } = this.scope
    const at = now()
    const id = `sug_${randomUUID()}`
    db.prepare(
      `INSERT INTO agent_suggestions(id, host_id, project_key, state, payload_json, digest,
         coalesce_key, author_json, expires_at, revision, created_at, updated_at,
         decided_at, decided_by, result_json)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, 1, ?, ?, NULL, NULL, '[]')`
    ).run(
      id,
      OWNING_HOST,
      projectKey,
      JSON.stringify(input.payload),
      input.digest,
      input.coalesceKey,
      JSON.stringify(input.author),
      input.expiresAt,
      at,
      at
    )
    return this.require(id)
  }

  /** Only a pending, unexpired draft can change. The revision names what was read. */
  revise(
    id: string,
    expectedRevision: number,
    input: { payload: SuggestionPayload; digest: string; coalesceKey: string }
  ): AgentSuggestion {
    const current = this.require(id)
    if (current.state !== 'pending') {
      throw new ReferenceRefusal('suggestion_closed')
    }
    if (current.revision !== expectedRevision) {
      throw new RevisionConflict(current)
    }
    const clash = this.coalesced(input.coalesceKey)
    if (clash && clash.id !== id) {
      throw new ReferenceRefusal('suggestion_closed')
    }
    const at = this.scope.now()
    this.scope.db
      .prepare(
        `UPDATE agent_suggestions SET payload_json = ?, digest = ?, coalesce_key = ?,
           revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ? AND state = 'pending'`
      )
      .run(
        JSON.stringify(input.payload),
        input.digest,
        input.coalesceKey,
        at,
        OWNING_HOST,
        this.scope.projectKey,
        id
      )
    return this.require(id)
  }

  /** Moves a reviewed draft to its decided state exactly once. */
  decide(
    id: string,
    expectedRevision: number,
    decision: {
      state: 'accepted' | 'declined' | 'expired' | 'deleted'
      by: string
      resultResourceIds?: readonly string[]
      acceptedSources?: readonly AcceptedSource[]
    }
  ): AgentSuggestion {
    const current = this.require(id)
    if (decision.state !== 'deleted' && current.state !== 'pending') {
      throw new ReferenceRefusal('suggestion_closed')
    }
    if (current.revision !== expectedRevision) {
      throw new RevisionConflict(current)
    }
    const at = this.scope.now()
    this.scope.db
      .prepare(
        `UPDATE agent_suggestions SET state = ?, decided_at = ?, decided_by = ?,
           result_json = ?, accepted_sources_json = ?, revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(
        decision.state,
        at,
        decision.by,
        JSON.stringify(decision.resultResourceIds ?? current.resultResourceIds),
        decision.acceptedSources === undefined ? null : JSON.stringify(decision.acceptedSources),
        at,
        OWNING_HOST,
        this.scope.projectKey,
        id
      )
    return this.require(id)
  }

  /** Past expiry a draft is closed. It is never silently kept as a catalog entry. */
  private expireDue(): void {
    this.scope.db
      .prepare(
        `UPDATE agent_suggestions SET state = 'expired', updated_at = ?
         WHERE host_id = ? AND project_key = ? AND state = 'pending' AND expires_at <= ?`
      )
      .run(this.scope.now(), OWNING_HOST, this.scope.projectKey, this.scope.now())
  }
}
