// `agentSession.readSkillFile`: one SKILL.md from a native chat's current skill view. The client
// names a path it was shown; the host answers only for a path that is in the session's view, so
// the call can never read anything else on the host.

import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import {
  ReadSkillFileParams,
  type AgentSessionReadSkillFileResult
} from '../../../../shared/rpc-contract/agent-session-read-skill-file-params'
import type {
  SharedSkillLaunch,
  SharedSkillViewEntry
} from '../../../../shared/native-chat-shared-skills'
import { LOCAL_READ_OPEN_FLAGS } from '../../../ipc/filesystem/local-regular-file-read'
import {
  sharedSkillBundleLinkPaths,
  sharedSkillEntryPaths
} from '../../../native-chat/shared-skills/shared-skill-catalog'
import { sharedSkillFileId } from '../../../native-chat/shared-skills/shared-skill-file-identity'
import { defineMethod } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

export const SKILL_FILE_READ_MAX_BYTES = 256 * 1024

const NOT_FOUND = 'not_found'

/** Carries the `not_found` wire code the runtime error mapper passes through to clients. */
export class SkillFileNotFoundError extends Error {
  readonly code = NOT_FOUND

  constructor() {
    super(NOT_FOUND)
  }
}

function entryForPath(launch: SharedSkillLaunch, path: string): SharedSkillViewEntry | undefined {
  return launch.view.entries.find((entry) =>
    [...sharedSkillEntryPaths(entry), ...sharedSkillBundleLinkPaths(launch, entry)].includes(path)
  )
}

function entryForRealPath(
  launch: SharedSkillLaunch,
  path: string
): SharedSkillViewEntry | undefined {
  return launch.view.entries.find((entry) => sharedSkillEntryPaths(entry).includes(path))
}

/** The head of a SKILL.md the view lists, up to the cap. The listed path is resolved at read time
 *  and the read goes ahead only when the resolved file is one of the view's own SKILL.md files,
 *  so a file, folder or bundle link swapped after the inventory cannot redirect it. The resolved
 *  file is opened without following a final link and only as a regular file, and only when the
 *  opened file is the one that path named at launch, so a folder above it swapped between the
 *  check and the open cannot redirect it either. A SKILL.md replaced since launch is refused. */
export async function readSharedSkillFile(
  launch: SharedSkillLaunch | undefined,
  path: string
): Promise<AgentSessionReadSkillFileResult> {
  if (!launch || !entryForPath(launch, path)) {
    throw new SkillFileNotFoundError()
  }
  try {
    const resolved = await realpath(path)
    const entry = entryForRealPath(launch, resolved)
    if (!entry) {
      throw new SkillFileNotFoundError()
    }
    const handle = await open(resolved, LOCAL_READ_OPEN_FLAGS | constants.O_NOFOLLOW)
    try {
      const stats = await handle.stat({ bigint: true })
      if (
        !stats.isFile() ||
        launch.fileIds?.get(resolved) !== sharedSkillFileId(stats) ||
        (await realpath(resolved)) !== resolved
      ) {
        throw new SkillFileNotFoundError()
      }
      const size = Number(stats.size)
      const buffer = Buffer.alloc(Math.min(size, SKILL_FILE_READ_MAX_BYTES))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return {
        name: entry.skill.displayName,
        path,
        source: entry.skill.source,
        content: buffer.subarray(0, bytesRead).toString('utf8'),
        truncated: size > SKILL_FILE_READ_MAX_BYTES
      }
    } finally {
      await handle.close()
    }
  } catch {
    throw new SkillFileNotFoundError()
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
