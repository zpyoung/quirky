// `agentSession.readSkillFile`: one SKILL.md from a native chat's current skill view. The client
// names a path it was shown; the host answers only for a path that is in the session's view, so
// the call can never read anything else on the host.

import {
  ReadSkillFileParams,
  type AgentSessionReadSkillFileResult
} from '../../../../shared/rpc-contract/agent-session-read-skill-file-params'
import type {
  SharedSkillLaunch,
  SharedSkillViewEntry
} from '../../../../shared/native-chat-shared-skills'
import { openLocalRegularFile } from '../../../ipc/filesystem/local-regular-file-read'
import {
  sharedSkillBundleLinkPaths,
  sharedSkillEntryPaths
} from '../../../native-chat/shared-skills/shared-skill-catalog'
import { defineMethod } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

export const SKILL_FILE_READ_MAX_BYTES = 256 * 1024

const NOT_FOUND = 'not_found'

function entryForPath(launch: SharedSkillLaunch, path: string): SharedSkillViewEntry | undefined {
  return launch.view.entries.find((entry) =>
    [...sharedSkillEntryPaths(entry), ...sharedSkillBundleLinkPaths(launch, entry)].includes(path)
  )
}

/** The head of a SKILL.md the view lists, up to the cap; the file is opened as a regular file only,
 *  so a path swapped for a device or pipe reads as missing. */
export async function readSharedSkillFile(
  launch: SharedSkillLaunch | undefined,
  path: string
): Promise<AgentSessionReadSkillFileResult> {
  const entry = launch ? entryForPath(launch, path) : undefined
  if (!entry) {
    throw new Error(NOT_FOUND)
  }
  try {
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      const buffer = Buffer.alloc(Math.min(stats.size, SKILL_FILE_READ_MAX_BYTES))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return {
        name: entry.skill.displayName,
        path,
        source: entry.skill.source,
        content: buffer.subarray(0, bytesRead).toString('utf8'),
        truncated: stats.size > SKILL_FILE_READ_MAX_BYTES
      }
    } finally {
      await handle.close()
    }
  } catch {
    throw new Error(NOT_FOUND)
  }
}

export const STRUCTURED_AGENT_SESSION_READ_SKILL_FILE_METHODS = [
  defineMethod({
    name: 'agentSession.readSkillFile',
    permission: 'workspace',
    params: ReadSkillFileParams,
    handler: async (params, ctx): Promise<AgentSessionReadSkillFileResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return readSharedSkillFile(host.readSharedSkillLaunch(params.sessionId), params.path)
    }
  })
]
