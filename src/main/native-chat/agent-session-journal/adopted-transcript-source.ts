import { basename, dirname, join } from 'node:path'
import { sessionIdFromFileName } from '../../ai-vault/session-scanner-accumulator'
import type { AgentType } from '../../../shared/agent-status-types'
import { normalizeRuntimePathForComparison } from '../../../shared/cross-platform-path'
import { readNodeFileWithinLimit } from '../../../shared/node-bounded-file-reader'
import { asRecord, extractString, parseJsonObject } from '../../ai-vault/session-scanner-values'
import {
  kimiSessionIndexPathFromStatePath,
  readKimiWorkDirBySessionId
} from '../../ai-vault/session-scanner-kimi-paths'
import { extractCopilotSessionRecordIdentity } from '../../copilot/copilot-session-identity'
import { readOpenCodeTranscriptSignalViaWorker } from '../../ai-vault/session-scanner-opencode-sqlite-worker-spawn'
import { samePiDirectory } from '../../pi/rpc-launch-resolution'
import { admitTranscriptPath } from '../transcript-path-admission'
import { adoptedDirectoryProbes } from './adopted-directory-probe'

export type AdoptedTranscriptSource = {
  providerSessionId: string
  workspaceCwd: string
  allowSubfolder?: true
}

export async function assertAdoptedSourceIdentity(
  source: AdoptedTranscriptSource,
  actual: { sessionId: string | null; cwd: string | null },
  requireCwd = true,
  signal?: AbortSignal,
  agent?: AgentType
): Promise<string | undefined> {
  if (actual.sessionId !== source.providerSessionId) {
    throw new Error('The saved conversation does not match the requested provider identity.')
  }
  if (!requireCwd) {
    return
  }
  if (!actual.cwd) {
    throw new Error('This conversation belongs to another directory.')
  }
  if (
    normalizeRuntimePathForComparison(actual.cwd.trim()) ===
    normalizeRuntimePathForComparison(source.workspaceCwd.trim())
  ) {
    return
  }
  if (source.allowSubfolder) {
    const folder = await adoptedDirectoryProbes.containedDirectory(
      source.workspaceCwd,
      actual.cwd,
      signal
    )
    if (folder.matched) {
      return folder.launchDirectory
    }
    throw new Error('This conversation belongs to another directory.')
  }
  const matched =
    agent === 'pi'
      ? await samePiDirectory(actual.cwd, source.workspaceCwd)
      : await adoptedDirectoryProbes.matches(source.workspaceCwd, actual.cwd, signal)
  if (!matched) {
    throw new Error('This conversation belongs to another directory.')
  }
  return undefined
}

/** Metadata is observed from the same lines that become the imported journal. */
export function adoptedTranscriptSourceObserver(input: {
  agent: AgentType
  filePath: string
  source: AdoptedTranscriptSource
  maxSourceBytes: number
  signal?: AbortSignal
}) {
  let sessionId: string | null =
    input.agent === 'claude' || input.agent === 'codex'
      ? sessionIdFromFileName(input.filePath)
      : null
  let cwd: string | null = null
  let sawCodexMetadata = false
  return {
    observe(line: string) {
      const record = parseJsonObject(line)
      if (!record) {
        return
      }
      if (input.agent === 'claude') {
        sessionId = extractString(record.sessionId) ?? sessionId
        cwd ??= extractString(record.cwd)
      } else if (input.agent === 'codex' && record.type === 'session_meta' && !sawCodexMetadata) {
        sawCodexMetadata = true
        const payload = asRecord(record.payload)
        sessionId = extractString(payload?.id) ?? sessionId
      } else if ((input.agent === 'omp' || input.agent === 'pi') && record.type === 'session') {
        sessionId = extractString(record.id)
        cwd = extractString(record.cwd)
      } else if (input.agent === 'copilot') {
        const identity = extractCopilotSessionRecordIdentity(record)
        sessionId ??= identity?.sessionId ?? null
        cwd ??= identity?.cwd ?? null
      }
    },
    async validate() {
      if (input.agent === 'grok') {
        const summaryPath = join(dirname(input.filePath), 'summary.json')
        if (!(await admitTranscriptPath(dirname(input.filePath), summaryPath))) {
          throw new Error('The conversation summary is outside its storage directory.')
        }
        const { buffer } = await readNodeFileWithinLimit(summaryPath, input.maxSourceBytes, {
          regularFileOnly: true
        })
        const summary = asRecord(asRecord(JSON.parse(buffer.toString('utf8')))?.info)
        sessionId = extractString(summary?.id) ?? sessionIdFromFileName(dirname(input.filePath))
        cwd = extractString(summary?.cwd)
      }
      if (input.agent === 'kimi') {
        const agentsDir = dirname(dirname(input.filePath))
        const sessionDir = dirname(agentsDir)
        const sessionsDir = dirname(dirname(sessionDir))
        const index = kimiSessionIndexPathFromStatePath(join(sessionDir, 'state.json'))
        if (
          basename(input.filePath) !== 'wire.jsonl' ||
          basename(agentsDir) !== 'agents' ||
          basename(sessionsDir) !== 'sessions' ||
          !(await admitTranscriptPath(dirname(sessionsDir), index))
        ) {
          throw new Error('The conversation is outside its Kimi session storage.')
        }
        sessionId = basename(sessionDir)
        cwd = (await readKimiWorkDirBySessionId(index)).get(sessionId) ?? null
      }
      if (input.agent === 'copilot' && basename(dirname(input.filePath)) !== sessionId) {
        throw new Error('The saved conversation header does not match its file identity.')
      }
      if (input.agent === 'pi' && sessionIdFromFileName(input.filePath) !== sessionId) {
        throw new Error('The saved conversation header does not match its file identity.')
      }
      return assertAdoptedSourceIdentity(
        input.source,
        { sessionId, cwd },
        input.agent !== 'codex',
        input.signal,
        input.agent
      )
    }
  }
}

export async function validateAdoptedOpenCodeSource(
  dbPath: string,
  source: AdoptedTranscriptSource,
  signal?: AbortSignal
): Promise<string | undefined> {
  const metadata = await readOpenCodeTranscriptSignalViaWorker(
    {
      dbPath,
      sessionId: source.providerSessionId
    },
    signal
  )
  return assertAdoptedSourceIdentity(
    source,
    {
      sessionId: metadata ? source.providerSessionId : null,
      cwd: metadata?.cwd ?? null
    },
    true,
    signal
  )
}
