import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from './cross-platform-path'
import type { AiVaultSession } from './ai-vault-types'

/** Shared membership for source admission, cached depth and displayed ownership. */
export function createAiVaultScopeCwdMatcher(
  scopePaths: readonly string[]
): (cwd: string | null | undefined) => boolean {
  const matches = createNormalizedAiVaultScopeCwdMatcher(scopePaths)
  return (cwd) => (cwd ? matches(normalizeRuntimePathForComparison(cwd)) : false)
}

/** The recorded cwd, or a host-resolved alias of it, is inside the scope. */
export function aiVaultSessionInScope(
  inScope: (cwd: string | null | undefined) => boolean,
  session: Pick<AiVaultSession, 'cwd' | 'cwdAliases'>
): boolean {
  return inScope(session.cwd) || (session.cwdAliases?.some((alias) => inScope(alias)) ?? false)
}

/** Pre-normalized variant for project attribution across many candidate roots. */
export function createNormalizedAiVaultScopeCwdMatcher(
  scopePaths: readonly string[]
): (normalizedCwd: string) => boolean {
  const matchers = scopePaths.map((scopePath) =>
    createNormalizedPathInsideOrEqualMatcher(scopePath)
  )
  return (cwd) => Boolean(cwd) && matchers.some((matches) => matches(cwd))
}
