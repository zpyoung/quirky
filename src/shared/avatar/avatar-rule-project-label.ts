import type { RuleScope } from './avatar-types'

export function avatarRuleProjectName(
  scope: RuleScope,
  names: Readonly<Record<string, string>> | undefined
): string | null {
  if (scope.kind !== 'project' || !scope.id || !names || !Object.hasOwn(names, scope.id)) {
    return null
  }
  const name = names[scope.id]
  return typeof name === 'string' ? name.trim() || null : null
}
