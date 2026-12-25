import { basename, dirname, extname } from 'node:path'
import { GROK_CHAT_HISTORY_FILE } from '../../shared/grok-session-paths'
import { GROK_AGENT_TRANSCRIPTS_DIR } from '../../shared/grok-agent-host-paths'
import { isOmpConversationDirectory } from '../ai-vault/session-scanner-omp-subagent-transcripts'

export type SessionIdLookupAgent = 'claude' | 'codex' | 'grok' | 'grok-agent-host' | 'omp'

/** How one agent names a session's transcript file, for lookup by session id. */
export type SessionFileIdLayout = {
  fileMatchesId: (path: string, sessionId: string) => boolean
  /** False skips a directory while looking for any id `wanted` accepts; depth 0 is a root child. */
  directoryPredicate?: (name: string, depth: number, wanted: (id: string) => boolean) => boolean
}

function stem(path: string): string {
  return basename(path, extname(path))
}

export const SESSION_FILE_ID_LAYOUTS: Record<SessionIdLookupAgent, SessionFileIdLayout> = {
  // `<projects>/<slug>/<id>.jsonl`
  claude: { fileMatchesId: (path, id) => basename(path) === `${id}.jsonl` },
  // `rollout-<ts>-<id>.jsonl`, date-nested; a reverted thread's is `rollout-<ts>-<thread id>_<rollout id>.jsonl`
  codex: {
    fileMatchesId: (path, id) => {
      const name = stem(path)
      return name === id || name.endsWith(`-${id}`) || name.endsWith(`_${id}`)
    }
  },
  // `<sessions>/<cwd group>/<id>/chat_history.jsonl`
  grok: {
    fileMatchesId: (path, id) =>
      basename(path) === GROK_CHAT_HISTORY_FILE && basename(dirname(path)) === id,
    directoryPredicate: (name, depth, wanted) => depth === 0 || (depth === 1 && wanted(name))
  },
  // `<projects>/<slug>/agent-transcripts/<id>/<id>.jsonl`
  'grok-agent-host': {
    fileMatchesId: (path, id) =>
      basename(path) === `${id}.jsonl` &&
      basename(dirname(path)) === id &&
      basename(dirname(dirname(path))) === GROK_AGENT_TRANSCRIPTS_DIR,
    directoryPredicate: (name, depth, wanted) =>
      depth === 0 ||
      (depth === 1 && name === GROK_AGENT_TRANSCRIPTS_DIR) ||
      (depth === 2 && wanted(name))
  },
  // `<sessions>/<cwd dir>/<ISO stamp>_<id>.jsonl`
  omp: {
    fileMatchesId: (path, id) => {
      const name = stem(path)
      return name === id || name.endsWith(`_${id}`)
    },
    // Why: a session's subagent transcripts live in its same-named `<stamp>_<uuid>/`
    // artifact dir, and one can end in `_<session id>` too — so descending would let
    // it win the suffix match over its own parent. Same prune as AI Vault discovery.
    directoryPredicate: isOmpConversationDirectory
  }
}
