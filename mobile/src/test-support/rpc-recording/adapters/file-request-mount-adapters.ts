import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { recordedOutcome, recordedResults } from '../recorded-sender'

const WORKSPACE = 'workspace-1'
/** The artifact a scenario reads; the path decides which of the two artifact methods it asks. */
function artifactSource(absolutePath: string) {
  return {
    source: 'terminalArtifact' as const,
    worktreeId: WORKSPACE,
    absolutePath,
    grantId: 'grant-1',
    terminalHandle: 'terminal-1',
    pathText: absolutePath.slice(absolutePath.lastIndexOf('/') + 1),
    cwd: '/logs'
  }
}

const ARTIFACT = artifactSource('/logs/run.txt')

/** The file reads and writes a session file tab runs. */
export function fileRequestMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'files.mutation-ownership': ({ client }) => {
      const capture = modules.load<typeof import('../../../files/mobile-file-mutation-ownership')>(
        'mobile/src/files/mobile-file-mutation-ownership.ts'
      ).captureMobileFileMutationOwnership
      return recordedOutcome('ownership', 'uncaptured', () => capture(client, `id:${WORKSPACE}`))
    },
    'files.preview-load': ({ client, effect }) => {
      const load = modules.load<typeof import('../../../files/mobile-file-preview-request')>(
        'mobile/src/files/mobile-file-preview-request.ts'
      ).loadMobileFilePreview
      return recordedOutcome('preview', 'unloaded', (args, name) =>
        name === 'worktree'
          ? load(client, WORKSPACE, String(args.path ?? 'docs/readme.md'))
          : load(client, artifactSource(String(args.path ?? '/logs/run.txt')), undefined, {
              onTerminalArtifactSourceRefreshed: (source: unknown) =>
                effect('artifact-source-refreshed', source)
            })
      )
    },
    'files.preview-save': ({ client, effect }) => {
      const save = modules.load<typeof import('../../../files/mobile-file-preview-request')>(
        'mobile/src/files/mobile-file-preview-request.ts'
      ).saveMobileTerminalArtifactPreview
      return recordedOutcome('saved', 'unsaved', (args, name) =>
        save(client, ARTIFACT, 'next', {
          onTerminalArtifactSourceRefreshed: (source: unknown) =>
            effect('artifact-source-refreshed', source),
          // The verified arm re-reads the artifact first; the blind arm writes straight away.
          ...(name === 'blind' ? {} : { baseContent: 'base' })
        })
      )
    },
    'files.tab-doc': ({ client }) => {
      const resolve = modules.load<typeof import('../../../files/mobile-file-tab-doc')>(
        'mobile/src/files/mobile-file-tab-doc.ts'
      ).resolveMobileFileTabDoc
      return recordedResults((_args, name) =>
        resolve(client, {
          worktreeId: WORKSPACE,
          relativePath: name === 'image' ? 'docs/logo.png' : 'docs/readme.md',
          ...(name === 'diff' ? { diffSource: 'staged' as const } : {})
        })
      )
    }
  }
}
