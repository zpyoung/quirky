import type { AvatarRule } from '../../../../shared/avatar/avatar-types'
import type { AvatarRulesResult } from '../../../../shared/rpc-contract/avatar-params'

/** One row of the Rules view: an avatar rule, or a workstream's standing rule unioned in. */
export type AvatarRuleRow =
  | { source: 'avatar'; rule: AvatarRule }
  | {
      source: 'workstream'
      workstreamId: string
      rule: { id: string; text: string; createdBy: string; createdAt: number }
    }

function parsedTime(value: string): number {
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : 0
}

/** Every live rule the avatar and your liaisons follow, oldest first. Removed rules are left out. */
export function avatarRuleRows(result: AvatarRulesResult | null): AvatarRuleRow[] {
  if (result === null) {
    return []
  }
  const rows: AvatarRuleRow[] = [
    ...result.rules
      .filter((rule) => rule.state !== 'removed')
      .map((rule): AvatarRuleRow => ({ source: 'avatar', rule })),
    ...result.workstreamRules.flatMap(({ workstreamId, rules }) =>
      rules
        .filter((rule) => rule.removedAt === null)
        .map((rule): AvatarRuleRow => ({
          source: 'workstream',
          workstreamId,
          rule: {
            id: rule.id,
            text: rule.text,
            createdBy: rule.createdBy,
            createdAt: parsedTime(rule.createdAt)
          }
        }))
    )
  ]
  return rows.sort((a, b) => a.rule.createdAt - b.rule.createdAt)
}

/** How many rules are in force: active avatar rules and every live workstream rule, not suggestions. */
export function avatarActiveRuleCount(result: AvatarRulesResult | null): number {
  return avatarRuleRows(result).filter(
    (row) => row.source === 'workstream' || row.rule.state === 'active'
  ).length
}
