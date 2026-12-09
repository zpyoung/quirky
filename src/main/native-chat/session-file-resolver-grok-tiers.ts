import { resolveGrokHomeDir, resolveGrokSessionsDir } from '../../shared/grok-session-paths'
import { grokAgentHostProjectsDir } from '../../shared/grok-agent-host-paths'

/** A pinned 1.x sessions store never widens to the 2.0 agent-host layout. */
export async function resolveGrokSessionTiers(
  lookup: (
    agent: 'grok' | 'grok-agent-host',
    hostDirs: readonly string[]
  ) => Promise<string | null>,
  pinnedSessionsDir: string | undefined
): Promise<string | null> {
  const legacyHit = await lookup('grok', [pinnedSessionsDir ?? resolveGrokSessionsDir()])
  if (legacyHit || pinnedSessionsDir) {
    return legacyHit
  }
  return lookup('grok-agent-host', [grokAgentHostProjectsDir(resolveGrokHomeDir())])
}
