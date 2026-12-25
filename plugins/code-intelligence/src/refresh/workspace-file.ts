import { randomUUID } from 'node:crypto'
import type { IndexContext } from './index-context'
import { WorkspaceSource } from './workspace-source'

type FileChoice = { relativePath: string; contentDigest?: string | undefined }

/** Why one file of a workspace can't be used. It names no file. */
export class WorkspaceFileUnreadable extends Error {
  constructor(readonly reason: 'unavailable' | 'source_changed' | 'oversized') {
    super(reason)
    this.name = 'WorkspaceFileUnreadable'
  }
}

/** One file as it is in the workspace now, if the host lets this project read it. */
export async function readWorkspaceFile(
  context: IndexContext,
  projectKey: string,
  workspaceId: string,
  { relativePath, contentDigest }: FileChoice,
  maxBytes: number
): Promise<{ text: string; contentDigest: string }> {
  const source = await WorkspaceSource.open(
    context,
    { projectKey, workspaceId, tree: 'working', overlays: [] },
    randomUUID(),
    { kind: 'files', files: [{ relativePath, ...(contentDigest ? { contentDigest } : {}) }] }
  )
  try {
    const [entry] = await source.entries(context)
    if (!entry || entry.relativePath !== relativePath) {
      throw new WorkspaceFileUnreadable('unavailable')
    }
    if (contentDigest !== undefined && entry.contentDigest !== contentDigest) {
      throw new WorkspaceFileUnreadable('source_changed')
    }
    if (entry.bytes > maxBytes) {
      throw new WorkspaceFileUnreadable('oversized')
    }
    return { text: await source.text(context, entry), contentDigest: entry.contentDigest }
  } finally {
    await source.close(context)
  }
}
