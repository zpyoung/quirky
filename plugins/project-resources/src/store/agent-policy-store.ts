import { z } from 'zod'
import {
  agentPolicyDefaultSchema,
  agentPolicyOverrideSchema,
  agentPolicySchema,
  agentVisibleFieldSchema,
  type AgentPolicy,
  type AgentPolicyDefault,
  type AgentPolicyOverride,
  type AgentPolicyScopeKind
} from '../agent-policy'
import { OWNING_HOST } from '../resource-entry'
import type { StoreScope } from './resources-db'

const defaultRow = z.object({
  policy: agentPolicySchema,
  version: z.number()
})

const overrideRow = z.object({
  scope_kind: z.enum(['resource', 'task', 'branch']),
  scope_id: z.string(),
  policy: agentPolicySchema,
  fields_json: z.string().nullable(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})

const fieldsSchema = z.array(agentVisibleFieldSchema)

/** Versioned project defaults and explicit scoped overrides. No row means the default rules. */
export class AgentPolicyStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  default(): AgentPolicyDefault | null {
    const row = this.scope.db
      .prepare(
        'SELECT policy, version FROM agent_policy_defaults WHERE host_id = ? AND project_key = ?'
      )
      .get(OWNING_HOST, this.scope.projectKey)
    return row ? agentPolicyDefaultSchema.parse(defaultRow.parse(row)) : null
  }

  /** Each change is a new version, so a manifest can name the default it resolved against. */
  setDefault(policy: AgentPolicy): AgentPolicyDefault {
    const { db, projectKey, now } = this.scope
    const at = now()
    const current = this.default()
    const version = (current?.version ?? 0) + 1
    db.prepare(
      `INSERT INTO agent_policy_defaults(host_id, project_key, policy, version, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(host_id, project_key) DO UPDATE SET policy = excluded.policy,
         version = excluded.version, updated_at = excluded.updated_at`
    ).run(OWNING_HOST, projectKey, policy, version, at)
    return { policy, version }
  }

  overrides(): AgentPolicyOverride[] {
    const rows = this.scope.db
      .prepare(
        `SELECT scope_kind, scope_id, policy, fields_json, revision, created_at, updated_at
         FROM agent_policy_overrides WHERE host_id = ? AND project_key = ?
         ORDER BY scope_kind, scope_id`
      )
      .all(OWNING_HOST, this.scope.projectKey)
    return rows.map((row) => this.readOverride(row))
  }

  setOverride(input: {
    scopeKind: AgentPolicyScopeKind
    scopeId: string
    policy: AgentPolicy
    fields?: readonly string[]
  }): AgentPolicyOverride {
    const { db, projectKey, now } = this.scope
    const at = now()
    const existing = this.find(input.scopeKind, input.scopeId)
    const revision = (existing?.revision ?? 0) + 1
    const fields = input.fields?.map((field) => fieldsSchema.element.parse(field))
    db.prepare(
      `INSERT INTO agent_policy_overrides(host_id, project_key, scope_kind, scope_id, policy,
         fields_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host_id, project_key, scope_kind, scope_id) DO UPDATE SET
         policy = excluded.policy, fields_json = excluded.fields_json,
         revision = excluded.revision, updated_at = excluded.updated_at`
    ).run(
      OWNING_HOST,
      projectKey,
      input.scopeKind,
      input.scopeId,
      input.policy,
      fields ? JSON.stringify(fields) : null,
      revision,
      at,
      at
    )
    return {
      scopeKind: input.scopeKind,
      scopeId: input.scopeId,
      policy: input.policy,
      ...(fields ? { fields } : {}),
      revision
    }
  }

  /** Removing an override returns the resource to the wider scopes. It grants nothing. */
  clearOverride(scopeKind: AgentPolicyScopeKind, scopeId: string): boolean {
    const deleted = this.scope.db
      .prepare(
        `DELETE FROM agent_policy_overrides
         WHERE host_id = ? AND project_key = ? AND scope_kind = ? AND scope_id = ?`
      )
      .run(OWNING_HOST, this.scope.projectKey, scopeKind, scopeId)
    return Number(deleted.changes) > 0
  }

  private find(scopeKind: AgentPolicyScopeKind, scopeId: string): AgentPolicyOverride | null {
    const row = this.scope.db
      .prepare(
        `SELECT scope_kind, scope_id, policy, fields_json, revision, created_at, updated_at
         FROM agent_policy_overrides
         WHERE host_id = ? AND project_key = ? AND scope_kind = ? AND scope_id = ?`
      )
      .get(OWNING_HOST, this.scope.projectKey, scopeKind, scopeId)
    return row ? this.readOverride(row) : null
  }

  private readOverride(row: unknown): AgentPolicyOverride {
    const parsed = overrideRow.parse(row)
    const fields =
      parsed.fields_json === null ? undefined : fieldsSchema.parse(JSON.parse(parsed.fields_json))
    return agentPolicyOverrideSchema.parse({
      scopeKind: parsed.scope_kind,
      scopeId: parsed.scope_id,
      policy: parsed.policy,
      ...(fields ? { fields } : {}),
      revision: parsed.revision
    })
  }
}
