import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observeStructuredSession } from '../runtime/structured-worker-authority'
import { listWorktreePtyIds } from '../workspace-cleanup-terminal-activity'

export type WorktreeActivityRuntime = Pick<
  QuirkyRuntimeService,
  'ensureStructuredAgentSessionHost' | 'getLocalProvider' | 'listTerminals'
>

/** Whether an agent, chat or terminal may still run in a worktree, whoever started it. */
export async function worktreeMayBeInUse(
  runtime: WorktreeActivityRuntime,
  worktreeId: string,
  path: string
): Promise<boolean> {
  try {
    await runtime.ensureStructuredAgentSessionHost()
    const chats = getStructuredAgentSessionHost()
    const provider = runtime.getLocalProvider()
    if (!chats || !provider) {
      return true
    }
    const openChat = chats.deps.store
      .listRecords()
      .some(
        ({ sessionId, location }) =>
          location.workspaceId === worktreeId &&
          location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
          observeStructuredSession(sessionId).status !== 'exited'
      )
    if (openChat || (await listWorktreePtyIds(runtime, provider, worktreeId)).size > 0) {
      return true
    }
    // A terminal of another workspace can work in here too.
    return (await provider.listProcesses({ deadlineMs: Date.now() + 5_000 })).some(
      ({ cwd }) => cwd !== '' && isPathInsideOrEqual(path, cwd)
    )
  } catch (error) {
    console.warn('[plugin-workspaces] could not check what runs in a worktree', error)
    return true
  }
}
