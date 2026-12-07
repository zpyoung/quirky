import { parseExecutionHostId } from '../../../../shared/execution-host'
import type {
  Workstream,
  WorkstreamDocKind
} from '../../../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { detectLanguage } from '@/lib/language-detect'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { selectWorkstreamHomeHostId } from '@/fork-workstreams/workstream-selectors'
import { useAppStore } from '@/store'

/** The markdown files every workstream keeps in its home folder. */
export const CONTEXT_DOCS: readonly { doc: WorkstreamDocKind; fileName: string }[] = [
  { doc: 'brief', fileName: 'brief.md' },
  { doc: 'plan', fileName: 'plan.md' },
  { doc: 'log', fileName: 'log.md' }
]

/** Brings a workspace to the front on the host that owns it; false when it is not open on this client. */
export function activateWorkspaceKey(workspaceKey: string, hostId: string): boolean {
  const scope = parseWorkspaceKey(workspaceKey)
  const parsedHost = parseExecutionHostId(hostId)
  return (
    activateAndRevealWorkspace(
      scope?.type === 'worktree' ? scope.worktreeId : workspaceKey,
      parsedHost && parsedHost.kind !== 'local' ? { executionHostId: parsedHost.id } : undefined
    ) !== false
  )
}

/** Opens one of the workstream's home-folder docs in the editor, in the home workspace on the host that owns it. */
export function openDoc(workstream: Pick<Workstream, 'id' | 'home'>, fileName: string): void {
  const { home } = workstream
  const state = useAppStore.getState()
  const hostId = selectWorkstreamHomeHostId(state, workstream)
  if (!activateWorkspaceKey(home.workspaceKey, hostId)) {
    return
  }
  const filePath = `${home.folderPath}/${fileName}`
  const host = parseExecutionHostId(hostId)
  state.openFile({
    filePath,
    relativePath: fileName,
    worktreeId: home.workspaceKey,
    runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null,
    language: detectLanguage(filePath),
    mode: 'edit'
  })
}
