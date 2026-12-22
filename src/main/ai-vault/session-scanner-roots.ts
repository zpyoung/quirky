import { claudeProfileHistoryDirs } from '../claude-accounts/claude-profile-installed-router'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/absolute-dir-override'
import { resolveOmpSessionsDir } from './omp-session-root'

// The one table of agent session roots that both AI Vault discovery and the
// native-chat transcript resolver read. Host roots are computed per call, not at
// module load, so a poll tracks the live home and env.

/**
 * This host's Claude projects roots, config-dir first. A structured Claude session
 * pins its account home to `CLAUDE_CONFIG_DIR || ~/.claude`, and the CLI writes
 * there; the default stays listed so history from before the variable was set is kept.
 */
export function claudeProjectsHostDirs(): string[] {
  const defaultHome = join(homedir(), '.claude')
  return uniqueDirs([
    join(resolveAbsoluteDirOverride(process.env.CLAUDE_CONFIG_DIR, defaultHome), 'projects'),
    join(defaultHome, 'projects')
  ])
}

/** This host's `CODEX_HOME` (or `~/.codex`) sessions root. */
export function codexHomeSessionsDir(): string {
  return join(
    resolveAbsoluteDirOverride(process.env.CODEX_HOME, join(homedir(), '.codex')),
    'sessions'
  )
}

// This host's Claude projects roots, account profiles included. Callers reading
// Claude session files by path use these roots to reject arbitrary paths.
export function claudeProjectsRootDirs(args: {
  claudeProjectsDir?: string
  /** Passed in by a scan worker, which has no account router of its own. */
  claudeProfileProjectsDirs?: readonly string[]
}): string[] {
  return uniqueDirs([
    ...(args.claudeProjectsDir ? [args.claudeProjectsDir] : claudeProjectsHostDirs()),
    ...(args.claudeProfileProjectsDirs ?? claudeProfileHistoryDirs('projects'))
  ])
}

export function uniqueDirs(dirs: readonly string[]): string[] {
  return dirs.filter((dir, index) => dirs.indexOf(dir) === index)
}

// Callers reading OMP session files by path use these roots to reject arbitrary paths.
export function ompSessionsRootDirs(args: { ompSessionsDir?: string }): string[] {
  return (
    [resolveOmpSessionsDir({ sessionsDir: args.ompSessionsDir })]
      // Why: OMP_CODING_AGENT_DIR='/' normalizes to '', which resolve()s to the
      // process cwd — an empty root would silently allowlist it.
      .filter((rootDir) => rootDir.trim().length > 0)
  )
}
