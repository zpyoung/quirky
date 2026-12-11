import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { parseJsonObject } from '../ai-vault/session-scanner-values'
import { readTranscriptSlice } from '../native-chat/wsl-transcript-fs-access'
import { isProviderRecord } from '../provider-process/provider-json-record'
import { readCodexRolloutSessionMetaId } from './codex-rollout-session-meta'

type ForkMode = 'ask' | 'auto'

const SETTINGS_TAIL_BYTES = 256 * 1024

export class CodexForkPostureError extends Error {}

export async function confirmCodexForkPosture(input: {
  receipt: unknown
  ceiling: ForkMode
  threadId: string
  filePath?: string
  codexHome: string
  signal: AbortSignal
}): Promise<ForkMode> {
  const { receipt, ceiling } = input
  if (!isProviderRecord(receipt) || !isProviderRecord(receipt.sandbox)) {
    throw new CodexForkPostureError('Codex did not report the fork sandbox or approvals.')
  }
  if (receipt.sandbox.type !== 'workspaceWrite' || receipt.approvalPolicy !== 'on-request') {
    throw new CodexForkPostureError(
      'Codex reported a sandbox or approval policy this chat cannot preserve.'
    )
  }
  const reviewer = receipt.approvalsReviewer
  if (reviewer !== 'user' && !(reviewer === 'auto_review' && ceiling === 'auto')) {
    throw new CodexForkPostureError(
      'Codex reported an unconfirmed or unauthorized fork approval reviewer.'
    )
  }
  // Only the new thread's own settings count; legacy copies can contain the source's snapshots.
  const settings = await readCopiedSettings(input)
  if (
    !settings ||
    !hasWorkspaceSandbox(settings.permission_profile) ||
    settings.approval_policy !== receipt.approvalPolicy ||
    settings.approvals_reviewer !== reviewer
  ) {
    throw new CodexForkPostureError(
      'The saved Codex fork does not confirm the sandbox and approvals Codex reported.'
    )
  }
  return reviewer === 'user' ? 'ask' : 'auto'
}

async function readCopiedSettings(input: {
  threadId: string
  filePath?: string
  codexHome: string
  signal: AbortSignal
}): Promise<Record<string, unknown> | null> {
  const { filePath, threadId, codexHome, signal } = input
  const sessions = join(codexHome, 'sessions')
  if (!filePath || !isAbsolute(filePath) || !isPathInsideOrEqual(sessions, filePath)) {
    return null
  }
  try {
    const [root, path] = await Promise.all([realpath(sessions), realpath(filePath)])
    if (!isPathInsideOrEqual(root, path)) {
      return null
    }
    const info = await stat(path)
    if (!info.isFile() || (await readCodexRolloutSessionMetaId(path, signal)) !== threadId) {
      return null
    }
    const offset = Math.max(0, info.size - SETTINGS_TAIL_BYTES)
    const tail = await readTranscriptSlice(path, offset, info.size - offset, 'exact', signal)
    if (tail.length !== info.size - offset || tail.at(-1) !== 10) {
      return null
    }
    const lines = tail.toString('utf8').split('\n')
    for (let index = lines.length - 2; index >= (offset === 0 ? 0 : 1); index--) {
      const row = parseJsonObject(lines[index] ?? '')
      if (!row) {
        return null
      }
      if (row.type !== 'event_msg' || !isProviderRecord(row.payload)) {
        continue
      }
      const event = row.payload
      if (event.type === 'thread_settings_applied' && event.thread_id === threadId) {
        return isProviderRecord(event.thread_settings) ? event.thread_settings : null
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    throw new CodexForkPostureError('Codex did not provide readable settings for the saved fork.', {
      cause: error
    })
  }
  return null
}

function hasWorkspaceSandbox(profile: unknown): boolean {
  if (!isProviderRecord(profile) || profile.type !== 'managed') {
    return false
  }
  const fs = profile.file_system
  if (!isProviderRecord(fs) || fs.type !== 'restricted' || !Array.isArray(fs.entries)) {
    return false
  }
  let workspaceWrite = false
  for (const entry of fs.entries) {
    if (!isProviderRecord(entry) || entry.access !== 'write' || !isProviderRecord(entry.path)) {
      continue
    }
    const { type, value, path } = entry.path
    if (type === 'path' && path === '/') {
      return false
    }
    if (type === 'special' && isProviderRecord(value)) {
      if (value.kind === 'root') {
        return false
      }
      if (
        (value.kind === 'project_roots' || value.kind === 'current_working_directory') &&
        value.subpath === undefined
      ) {
        workspaceWrite = true
      }
    }
  }
  return workspaceWrite
}
