import { claudeProfileHistoryDirs } from '../claude-accounts/claude-profile-installed-router'
import { extname, join } from 'node:path'
import type { AgentType } from '../../shared/native-chat-types'
import {
  resolveNativeChatTranscriptAgent,
  type NativeChatTranscriptAgent
} from '../../shared/native-chat-agent-support'
import { walkSessionFiles } from '../ai-vault/session-scanner-discovery'
import { resolveOmpSessionsDir } from '../ai-vault/omp-session-root'
import {
  claudeProjectsHostDirs,
  codexHomeSessionsDir,
  uniqueDirs
} from '../ai-vault/session-scanner-roots'
import { resolveQuirkyManagedCodexHomePath } from '../codex/codex-home-paths'
import { findGrokChatHistoryBySessionId } from '../../shared/grok-session-paths'
import { findGrokAgentHostTranscriptBySessionId } from '../../shared/grok-agent-host-paths'
import { resolveGrokSessionTiers } from './session-file-resolver-grok-tiers'
import {
  hostAdditionalCodexHomePaths,
  toHostReadableTranscriptPath
} from './host-readable-transcript-path'
import { SESSION_FILE_ID_LAYOUTS, type SessionIdLookupAgent } from './session-file-id-layouts'
import { parseSshTranscriptPath } from './ssh-transcript-path'

// Why: roots come from the shared table AI Vault discovery reads, computed per
// call so they track the live home. An earlier root wins: that is what keeps one
// account's transcript from resolving to another's.
function claudeProjectsDirs(): string[] {
  return uniqueDirs([...claudeProjectsHostDirs(), ...claudeProfileHistoryDirs('projects')])
}

// Why: Quirky launches Codex with its own managed CODEX_HOME, so Quirky-started rollouts
// land there; search it first, then CODEX_HOME/~/.codex for non-Quirky sessions.
// resolveQuirkyManagedCodexHomePath avoids the getter's mkdirSync; creating the
// runtime home belongs to launch, not this resolve poll.
function codexSessionsDirs(): string[] {
  return uniqueDirs([join(resolveQuirkyManagedCodexHomePath(), 'sessions'), codexHomeSessionsDir()])
}

// Why a tier after a miss: per-account homes
// are listed by a lookup that touches the disk, which the common hit should not pay.
function codexAccountSessionsDirs(): string[] {
  try {
    return hostAdditionalCodexHomePaths().map((home) => join(home, 'sessions'))
  } catch (error) {
    // Why: an unlistable account home must not turn a plain miss into a failed lookup.
    console.warn('[session-file-resolver] could not list Codex account homes:', error)
    return []
  }
}

export type ResolveSessionFileOptions = {
  /** Execution admission must distinguish an unreadable tree from an absent source. */
  strictErrors?: boolean
  /** Override the Claude projects root (used by tests / isolated scans). */
  claudeProjectsDir?: string
  /** Override the Codex sessions roots, searched in order (tests / isolated
   *  scans). Defaults to the quirky-managed home then CODEX_HOME/~/.codex. */
  codexSessionsDirs?: string[]
  /** Override the Grok sessions root (`~/.grok/sessions`). */
  grokSessionsDir?: string
  /** Override the omp sessions root (`~/.omp/agent/sessions`). */
  ompSessionsDir?: string
  /** Authoritative transcript path reported by the agent hook
   *  (`providerSession.transcriptPath`). When set and the file exists, it is used
   *  directly — recent Claude Code names the transcript with a UUID that differs
   *  from the hook session_id, so the id-based glob below would miss it. */
  transcriptPath?: string
}

/**
 * Resolve the on-disk JSONL transcript path for a given agent + session id.
 *
 * Prefers the hook-reported `transcriptPath` when it exists on disk (authoritative).
 * Otherwise: Claude nests transcripts by project slug
 * (`~/.claude/projects/<slug>/<id>.jsonl`), so we glob the projects subdirs for
 * `<id>.jsonl`. Codex stores rollout files under date-nested dirs whose file name
 * embeds the session id, so we match by the session id appearing in the file name.
 * Returns null when no matching transcript exists.
 */
export async function resolveSessionFilePath(
  agent: AgentType,
  sessionId: string,
  options: ResolveSessionFileOptions = {},
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (!transcriptAgent || transcriptAgent === 'opencode') {
    return null
  }
  // Why: the hook's transcript_path is the exact file the agent is writing, so it
  // beats reconstructing a path from the session id; stale/missing paths fall
  // through to the id-based search.
  const hookPath = options.transcriptPath?.trim()
  // An SSH host's transcript is read only where its hook said; never search this machine for it.
  if (hookPath && parseSshTranscriptPath(hookPath)) {
    return extname(hookPath) === '.jsonl' ? hookPath : null
  }
  if (hookPath && extname(hookPath) === '.jsonl') {
    const hostReadable = await toHostReadableTranscriptPath(hookPath, signal)
    if (hostReadable) {
      return hostReadable
    }
  }

  return resolveSessionFileById(transcriptAgent, sessionId, options, signal)
}

async function resolveSessionFileById(
  transcriptAgent: NativeChatTranscriptAgent,
  sessionId: string,
  options: ResolveSessionFileOptions,
  signal?: AbortSignal
): Promise<string | null> {
  if (transcriptAgent === 'opencode') {
    return null
  }
  const trimmedId = sessionId.trim()
  if (!trimmedId) {
    return null
  }

  // An explicit root is the caller naming the exact tree its session pinned; adding
  // a fallback there could resolve a different account's transcript.
  if (transcriptAgent === 'claude') {
    const override = options.claudeProjectsDir
    return resolveTiered('claude', trimmedId, override ? [override] : claudeProjectsDirs(), {
      signal,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'codex') {
    const override = options.codexSessionsDirs
    return resolveTiered('codex', trimmedId, override ?? codexSessionsDirs(), {
      ...(override ? {} : { accountDirs: codexAccountSessionsDirs }),
      signal,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'grok') {
    return resolveGrokSessionTiers(
      (agent, hostDirs) =>
        resolveTiered(agent, trimmedId, hostDirs, {
          signal,
          strictErrors: options.strictErrors
        }),
      options.grokSessionsDir
    )
  }
  if (transcriptAgent === 'omp') {
    const override = options.ompSessionsDir
    const root = resolveOmpSessionsDir({ sessionsDir: override })
    return resolveTiered('omp', trimmedId, root ? [root] : [], {
      signal,
      strictErrors: options.strictErrors
    })
  }
  // Why: a new transcript agent must pick its own resolver. Falling through to
  // OMP's scan would search the wrong root with a foreign session id, so fail
  // the build here instead of resolving silently wrong at runtime.
  transcriptAgent satisfies never
  return null
}

/**
 * Search this host's roots in order (an earlier root wins), then — only on a miss —
 * its per-account roots.
 */
async function resolveTiered(
  agent: SessionIdLookupAgent,
  sessionId: string,
  hostDirs: readonly string[],
  options: {
    accountDirs?: () => readonly string[]
    signal?: AbortSignal
    strictErrors?: boolean
  }
): Promise<string | null> {
  const { signal } = options
  const hit = await findFirstInDirs(agent, sessionId, hostDirs, signal, options.strictErrors)
  if (hit) {
    return hit
  }
  const accountDirs = (options.accountDirs?.() ?? []).filter((dir) => !hostDirs.includes(dir))
  return findFirstInDirs(agent, sessionId, accountDirs, signal, options.strictErrors)
}

async function findFirstInDirs(
  agent: SessionIdLookupAgent,
  sessionId: string,
  dirs: readonly string[],
  signal?: AbortSignal,
  strictErrors?: boolean
): Promise<string | null> {
  for (const dir of dirs) {
    const hit = await findHostSessionFile(agent, dir, sessionId, signal, strictErrors)
    if (hit) {
      return hit
    }
  }
  return null
}

async function findHostSessionFile(
  agent: SessionIdLookupAgent,
  root: string,
  sessionId: string,
  signal?: AbortSignal,
  strictErrors?: boolean
): Promise<string | null> {
  if (agent === 'grok-agent-host' || (agent === 'grok' && !strictErrors)) {
    // Why: Native Chat runs on the main thread; use the bounded async direct-layout
    // lookup instead of a recursive full-tree scan.
    signal?.throwIfAborted()
    const findBySessionId =
      agent === 'grok' ? findGrokChatHistoryBySessionId : findGrokAgentHostTranscriptBySessionId
    const history = await findBySessionId(root, sessionId)
    signal?.throwIfAborted()
    return history
  }
  const { fileMatchesId, directoryPredicate } = SESSION_FILE_ID_LAYOUTS[agent]
  const wanted = (id: string): boolean => id === sessionId
  // No existence pre-check: the walk yields [] for a missing root, and a sync
  // probe would block the main thread.
  const files = await walkSessionFiles(root, agent, [], {
    extensions: new Set(['.jsonl']),
    filePredicate: (path) => fileMatchesId(path, sessionId),
    directoryPredicate: directoryPredicate
      ? (name, depth) => directoryPredicate(name, depth, wanted)
      : undefined,
    signal,
    strictErrors
  })
  return files[0] ?? null
}
