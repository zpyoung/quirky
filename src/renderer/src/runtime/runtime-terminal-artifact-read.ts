import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { RuntimeReadableFileContent } from './runtime-file-client-types'
import { readRemoteFileContent } from './runtime-remote-file-content'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'

// Why: hosts cap a grant write at their mobile read budget, so a larger file opens read-only.
const TERMINAL_ARTIFACT_WRITE_MAX_BYTES = 512 * 1024

/** Reads a host file outside every workspace through the grant its host issued for it. */
export async function readRuntimeTerminalArtifactContent(args: {
  target: RuntimeClientTarget & { kind: 'environment' }
  worktreeId: string
  absolutePath: string
  grantId: string
  pageOversizedBinary: boolean
}): Promise<RuntimeReadableFileContent> {
  const content = await readRemoteFileContent(
    {
      target: args.target,
      worktree: toRuntimeWorktreeSelector(args.worktreeId),
      grantId: args.grantId,
      absolutePath: args.absolutePath
    },
    { pageOversizedBinary: args.pageOversizedBinary }
  )
  return {
    ...content,
    terminalArtifactGrantId: args.grantId,
    ...(grantCanSave(content) ? {} : { readOnly: true as const })
  }
}

/** A grant saves only text within one write; a larger or binary file opens read-only. */
function grantCanSave(content: RuntimeReadableFileContent): boolean {
  // Why the length first: UTF-8 never takes fewer bytes than UTF-16 units, so long text skips encoding.
  return (
    !content.isBinary &&
    content.content.length <= TERMINAL_ARTIFACT_WRITE_MAX_BYTES &&
    new TextEncoder().encode(content.content).byteLength <= TERMINAL_ARTIFACT_WRITE_MAX_BYTES
  )
}
