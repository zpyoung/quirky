import type { IndexContext } from '../refresh/index-context'
import { readWorkspaceFile, WorkspaceFileUnreadable } from '../refresh/workspace-file'
import type { RunFile } from './observation-contract'

const REASONS = {
  unavailable: 'export_unavailable',
  source_changed: 'source_changed',
  oversized: 'oversized_export'
} as const satisfies Record<WorkspaceFileUnreadable['reason'], string>

/** Why a file that a run left behind can't be used. The reason names no file. */
export class RunFileUnreadable extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'RunFileUnreadable'
  }
}

/** The text of a file the caller names: what it passed, or a file of the approved workspace. */
export async function runFileText(
  context: IndexContext,
  projectKey: string,
  workspaceId: string,
  chosen: RunFile,
  maxBytes: number
): Promise<string> {
  if ('text' in chosen) {
    return chosen.text
  }
  try {
    const { text } = await readWorkspaceFile(context, projectKey, workspaceId, chosen, maxBytes)
    return text
  } catch (error) {
    throw error instanceof WorkspaceFileUnreadable
      ? new RunFileUnreadable(REASONS[error.reason])
      : error
  }
}
