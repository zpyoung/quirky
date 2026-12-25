import { basename, join } from 'node:path'
import { externalFileHandles } from '../../../src/main/plugins/external-file-handle'
import { fileSightings } from '../../../src/main/plugins/file-sighting'
import type { FileReferencesPort } from '../../../src/main/plugins/plugin-file-references'
import { sourceCitationSeals } from '../../../src/main/plugins/source-citation-seal'

/** Real file checks over the fixture's folder and its Git worktrees, each in a folder of its name. */
export function recoveryWorkspaceFiles(profile: string): FileReferencesPort {
  const keyFile = join(profile, 'file-reference-key')
  return {
    resolveWorkspace: async (workspaceId) =>
      workspaceId.startsWith('folder:')
        ? { kind: 'folder', path: join(profile, 'folders', 'notes'), remote: false }
        : { kind: 'git', path: join(profile, 'worktrees', basename(workspaceId)), remote: false },
    handles: externalFileHandles(keyFile),
    sightings: fileSightings(keyFile),
    citations: sourceCitationSeals(keyFile)
  }
}
