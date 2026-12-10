import {
  readOpenCodeTranscriptPage,
  readOpenCodeTranscriptSignal
} from '../native-chat/transcript-opencode-sqlite-query'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import { captureOpenCodeSqliteSession } from './session-scanner-opencode-sqlite-capture'
import { listOpenCodeSqliteSessions } from './session-scanner-opencode-sqlite-list'
import { parseOpenCodeSqliteSession } from './session-scanner-opencode-sqlite'
import { listOpenCode2SqliteSessions } from './session-scanner-opencode2-sqlite-list'
import {
  captureOpenCode2SqliteSession,
  parseOpenCode2SqliteSession
} from './session-scanner-opencode2-sqlite'
import type {
  OpenCodeSqliteWorkerRequest,
  OpenCodeSqliteWorkerResponse
} from './session-scanner-opencode-sqlite-worker-protocol'

import { withFullFirstUserPromptCapture } from './session-scanner-first-user-prompt-capture'
import { hasHermesSession, readHermesChatTranscript } from '../hermes/hermes-chat-transcript'
import {
  captureHermesSqliteSession,
  listHermesSqliteSessions,
  parseHermesSqliteSession
} from '../hermes/hermes-history-scanner'

export async function handleOpenCodeSqliteRequest(
  request: OpenCodeSqliteWorkerRequest
): Promise<OpenCodeSqliteWorkerResponse> {
  try {
    if (request.kind === 'hermes-exists' || request.kind === 'hermes-transcript') {
      const value =
        request.kind === 'hermes-exists'
          ? hasHermesSession(request)
          : readHermesChatTranscript(request)
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'native-page' || request.kind === 'native-signal') {
      const value =
        request.kind === 'native-signal'
          ? readOpenCodeTranscriptSignal(request.dbPath, request.sessionId, request.agent)
          : readOpenCodeTranscriptPage({ ...request, limit: request.limit ?? 50 })
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'list') {
      const issues: AiVaultScanIssue[] = []
      if (request.agent === 'hermes') {
        const candidates = listHermesSqliteSessions({
          ...request,
          limit: request.limit ?? Infinity,
          issues
        })
        return { id: request.id, ok: true, value: { candidates, issues } }
      }
      const candidates =
        request.agent === 'opencode2'
          ? await listOpenCode2SqliteSessions({
              dbPaths: request.dbPaths,
              limit: request.limit ?? Infinity,
              issues,
              scopePaths: request.scopePaths
            })
          : await listOpenCodeSqliteSessions({
              dbPaths: request.dbPaths,
              limit: request.limit ?? Infinity,
              issues,
              agent: request.agent === 'zcode' ? 'zcode' : 'opencode',
              scopePaths: request.scopePaths
            })
      return { id: request.id, ok: true, value: { candidates, issues } }
    }
    if (request.kind === 'capture') {
      if (request.agent === 'hermes') {
        return { id: request.id, ok: true, value: captureHermesSqliteSession(request) }
      }
      const capture =
        request.agent === 'opencode2'
          ? await captureOpenCode2SqliteSession(request)
          : await captureOpenCodeSqliteSession({
              ...request,
              agent: request.agent === 'zcode' ? 'zcode' : 'opencode'
            })
      return { id: request.id, ok: true, value: capture }
    }
    if (request.kind !== 'parse') {
      throw new Error('Unsupported OpenCode SQLite request')
    }
    const parse = async () => {
      if (request.agent === 'hermes') {
        return parseHermesSqliteSession(request)
      }
      return request.agent === 'opencode2'
        ? await parseOpenCode2SqliteSession({
            dbPath: request.dbPath,
            sessionId: request.sessionId,
            platform: request.platform
          })
        : await parseOpenCodeSqliteSession({
            dbPath: request.dbPath,
            sessionId: request.sessionId,
            platform: request.platform,
            agent: request.agent === 'zcode' ? 'zcode' : 'opencode'
          })
    }
    const session = request.fullFirstUserPrompt
      ? await withFullFirstUserPromptCapture(parse)
      : await parse()
    return { id: request.id, ok: true, value: session }
  } catch (err) {
    return { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
