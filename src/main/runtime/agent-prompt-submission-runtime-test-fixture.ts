import { vi } from 'vitest'
import type { TuiAgent } from '../../shared/tui-agent'
import { WRITE_ACCEPTED, writeRefused } from '../../shared/pty-write-settlement'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'
import { QuirkyRuntimeService } from './quirky-runtime'
import { makeStore } from './runtime-rpc-worktree-store-fixtures'

export const AGENT_PROMPT_TEST_WORKTREE_PATH = '/tmp/worktree-a'
export const AGENT_PROMPT_TEST_WORKTREE_ID = 'repo-1::/tmp/worktree-a'

export async function createAgentPromptSubmissionRuntime(
  onWrite: (runtime: QuirkyRuntimeService, data: string, writeIndex: number) => void,
  launchAgent: TuiAgent = 'aider',
  write?: (runtime: QuirkyRuntimeService, ptyId: string, data: string) => boolean,
  getAgentStatusSnapshot?: () => AgentStatusIpcPayload[],
  options: { settleWrites?: boolean; workspaceSelector?: string; incarnationId?: string } = {}
): Promise<{ runtime: QuirkyRuntimeService; handle: string; writes: string[] }> {
  const runtime = new QuirkyRuntimeService(makeStore() as never, undefined, {
    getAgentStatusSnapshot
  })
  const writes: string[] = []
  const writeData = (ptyId: string, data: string): boolean => {
    writes.push(data)
    onWrite(runtime, data, writes.length)
    return write?.(runtime, ptyId, data) ?? true
  }
  runtime.setPtyController({
    spawn: async () => ({ id: 'pty-prompt', incarnationId: options.incarnationId }),
    write: writeData,
    ...(options.settleWrites
      ? {
          writeWithSettlement: (ptyId: string, data: string) =>
            writeData(ptyId, data) ? WRITE_ACCEPTED : writeRefused('provider_refused_write')
        }
      : {}),
    kill: () => true,
    getForegroundProcess: async () => (write ? launchAgent : null)
  })
  const terminal = await runtime.createTerminal(
    options.workspaceSelector ?? `path:${AGENT_PROMPT_TEST_WORKTREE_PATH}`,
    { launchAgent }
  )
  // The pane holds a live agent, which its host would find in front of its terminal.
  vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
  return { runtime, handle: terminal.handle, writes }
}
