import { randomUUID } from 'node:crypto'
import type { IndexContext } from '../refresh/index-context'
import { WorkspaceSource } from '../refresh/workspace-source'
import type { RunFile } from './observation-contract'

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
  const { relativePath, contentDigest } = chosen
  const source = await WorkspaceSource.open(
    context,
    { projectKey, workspaceId, tree: 'working', overlays: [] },
    randomUUID(),
    { kind: 'files', files: [{ relativePath, ...(contentDigest ? { contentDigest } : {}) }] }
  )
  try {
    const [entry] = await source.entries(context)
    if (!entry || entry.relativePath !== relativePath) {
      throw new RunFileUnreadable('export_unavailable')
    }
    if (contentDigest !== undefined && entry.contentDigest !== contentDigest) {
      throw new RunFileUnreadable('source_changed')
    }
    if (entry.bytes > maxBytes) {
      throw new RunFileUnreadable('oversized_export')
    }
    return await source.text(context, entry)
  } finally {
    await source.close(context)
  }
}
