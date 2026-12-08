import { avatarRuleSchema } from '../../shared/avatar/avatar-schema'
import { newAvatarRuleState } from '../../shared/avatar/avatar-rules'
import type {
  ActionRuleSpec,
  AvatarRule,
  AvatarRuleAuthor,
  AvatarRuleKind,
  AvatarCoverableKind,
  RuleScope
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

export type AvatarRuleInput = {
  text: string
  kind: AvatarRuleKind
  action: ActionRuleSpec | null
  scope: RuleScope
  /** Ignored for an action rule. */
  coversKinds?: AvatarCoverableKind[] | null
}

function toRule(row: Record<string, unknown> | undefined): AvatarRule | null {
  if (row === undefined || typeof row.rule_json !== 'string') {
    return null
  }
  const parsed = avatarRuleSchema.safeParse(parseStoredJson(row.rule_json))
  return parsed.success ? parsed.data : null
}

/** Every avatar rule, workstream-scoped ones included. Removed rules stay as `removed` for the log. */
export class AvatarRuleStore {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Adds a rule in the state its author earns: yours active, the avatar's active only if it narrows. */
  add(input: AvatarRuleInput, createdBy: AvatarRuleAuthor): AvatarRule {
    const now = this.now()
    const rule: AvatarRule = {
      id: createTimeOrderedId('arule_', now),
      text: input.text,
      kind: input.kind,
      action: input.kind === 'action' ? input.action : null,
      scope: input.scope,
      coversKinds: input.kind === 'judgment' ? (input.coversKinds ?? null) : null,
      createdBy,
      createdAt: now,
      removedAt: null,
      ...newAvatarRuleState(input, createdBy, now)
    }
    this.save(rule)
    return rule
  }

  get(id: string): AvatarRule | null {
    return toRule(
      this.database.connection().prepare('SELECT rule_json FROM avatar_rules WHERE id = ?').get(id)
    )
  }

  /** Proposed and active rules, oldest first. */
  listLive(): AvatarRule[] {
    return this.query("SELECT rule_json FROM avatar_rules WHERE state != 'removed'")
  }

  listActive(): AvatarRule[] {
    return this.query("SELECT rule_json FROM avatar_rules WHERE state = 'active'")
  }

  /**
   * Your confirmation: the rule becomes active and may authorize, optionally with a narrower scope
   * or fewer covered kinds. The caller checks that both only narrow.
   */
  confirm(
    id: string,
    narrowing: {
      scope?: RuleScope
      coversKinds?: AvatarCoverableKind[]
      action?: AvatarRule['action']
    } = {}
  ): AvatarRule | null {
    return this.update(id, (rule) =>
      rule.state === 'removed'
        ? null
        : {
            ...rule,
            state: 'active',
            confirmedAt: this.now(),
            scope: narrowing.scope ?? rule.scope,
            action: narrowing.action ?? rule.action,
            coversKinds:
              rule.kind === 'judgment' ? (narrowing.coversKinds ?? rule.coversKinds) : null
          }
    )
  }

  remove(id: string): AvatarRule | null {
    return this.update(id, (rule) =>
      rule.state === 'removed' ? null : { ...rule, state: 'removed', removedAt: this.now() }
    )
  }

  private update(id: string, change: (rule: AvatarRule) => AvatarRule | null): AvatarRule | null {
    return this.database.write(() => {
      const current = this.get(id)
      const next = current === null ? null : change(current)
      if (next !== null) {
        this.save(next)
      }
      return next
    })
  }

  private save(rule: AvatarRule): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO avatar_rules (id, rule_json, state, updated_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET rule_json = excluded.rule_json, state = excluded.state, updated_ms = excluded.updated_ms`
        )
        .run(rule.id, JSON.stringify(rule), rule.state, this.now())
    )
  }

  private query(sql: string): AvatarRule[] {
    return this.database
      .connection()
      .prepare(`${sql} ORDER BY rowid`)
      .all()
      .map(toRule)
      .filter((rule): rule is AvatarRule => rule !== null)
  }
}
