import { z } from 'zod'
import { AVATAR_RULE_CONDITION_VALUES } from '../../shared/avatar/avatar-floor-lifting'
import {
  ruleLimitSuffix,
  ruleProposalSuffix,
  settleableKinds
} from '../../shared/avatar/avatar-rules'
import { ruleScopeSchema } from '../../shared/avatar/avatar-schema'
import {
  ACTION_RULE_EFFECT_VALUES,
  AVATAR_COVERABLE_KIND_VALUES,
  AVATAR_RULE_KIND_VALUES,
  type AvatarCoverableKind,
  type AvatarRule
} from '../../shared/avatar/avatar-types'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarStores } from './avatar-stores'

const RuleAddArgs = z.object({
  text: z.string(),
  kind: z.enum(AVATAR_RULE_KIND_VALUES),
  action: z
    .object({
      verb: z.string(),
      effect: z.enum(ACTION_RULE_EFFECT_VALUES),
      pattern: z.object({ kind: z.enum(['command', 'tool']), value: z.string() }).optional(),
      condition: z.enum(AVATAR_RULE_CONDITION_VALUES).optional()
    })
    .optional(),
  scope: ruleScopeSchema,
  itemId: z.string().optional(),
  coversKinds: z.array(z.enum(AVATAR_COVERABLE_KIND_VALUES)).optional()
})
const RuleRemoveArgs = z.object({ ruleId: z.string() })

/** The named kinds, else the kind of the item the judgment proposal came from. */
function proposedCoverage(
  inbox: AvatarStores['inbox'],
  args: z.infer<typeof RuleAddArgs>
): AvatarCoverableKind[] | null {
  let kinds = args.coversKinds
  if (kinds === undefined && args.itemId !== undefined) {
    const item = inbox.get(args.itemId)
    if (item === null) {
      throw new AvatarGateError('avatar_verb_refused', `No item ${args.itemId}.`, {
        itemId: args.itemId
      })
    }
    kinds = [item.kind]
  }
  const covered = settleableKinds(kinds ?? [])
  return covered.length === 0 ? null : covered
}

export function proposeAvatarRule(
  stores: Pick<AvatarStores, 'inbox' | 'rules' | 'log'>,
  input: unknown,
  newestAgentRead: string | undefined
): { rule: AvatarRule } {
  const args = RuleAddArgs.parse(input)
  const limits = args.action === undefined ? '' : ruleLimitSuffix(args.action)
  const rule = stores.rules.add(
    {
      text: `${args.text}${limits}${ruleProposalSuffix(newestAgentRead)}`,
      kind: args.kind,
      action: args.action ?? null,
      scope: args.scope,
      coversKinds: args.kind === 'judgment' ? proposedCoverage(stores.inbox, args) : null
    },
    'avatar'
  )
  stores.log.append({
    kind: 'action',
    target: null,
    body: { verb: 'avatar_rule_add', ruleId: rule.id, state: rule.state }
  })
  return { rule }
}

export function removeAvatarRuleAfterGate(
  stores: Pick<AvatarStores, 'rules' | 'log'>,
  input: unknown
): { removed: true } {
  const { ruleId } = RuleRemoveArgs.parse(input)
  if (stores.rules.remove(ruleId) === null) {
    throw new AvatarGateError('avatar_verb_refused', `No live rule ${ruleId}.`, { ruleId })
  }
  stores.log.append({
    kind: 'action',
    target: null,
    body: { verb: 'avatar_rule_remove', ruleId }
  })
  return { removed: true }
}
