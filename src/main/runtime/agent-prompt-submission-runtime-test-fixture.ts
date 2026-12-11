import { vi } from 'vitest'
import type { TuiAgent } from '../../shared/tui-agent'
import { QuirkyRuntimeService } from './quirky-runtime'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import { makeStore } from './runtime-rpc-worktree-store-fixtures'

export const AGENT_PROMPT_TEST_WORKTREE_PATH = '/tmp/worktree-a'
export const AGENT_PROMPT_TEST_WORKTREE_ID = 'repo-1::/tmp/worktree-a'

export async function createAgentPromptSubmissionRuntime(
  onWrite: (runtime: QuirkyRuntimeService, data: string, writeIndex: number) => void,
  launchAgent: TuiAgent = 'aider',
  write?: (runtime: QuirkyRuntimeService, ptyId: string, data: string) => boolean,
  process?: { incarnationId: string; inspect: NonNullable<RuntimePtyController['inspectProcess']> }
): Promise<{ runtime: QuirkyRuntimeService; handle: string; writes: string[] }> {
  const runtime = new QuirkyRuntimeService(makeStore() as never)
  const writes: string[] = []
  runtime.setPtyController({
    spawn: async () => ({ id: 'pty-prompt', incarnationId: process?.incarnationId }),
    write: (_ptyId, data) => {
      writes.push(data)
      onWrite(runtime, data, writes.length)
      return write?.(runtime, _ptyId, data) ?? true
    },
    kill: () => true,
    ...(process && { inspectProcess: process.inspect }),
    getForegroundProcess: async () => (write ? launchAgent : null)
  })
  const terminal = await runtime.createTerminal(`path:${AGENT_PROMPT_TEST_WORKTREE_PATH}`, {
    launchAgent
  })
  // The pane holds a live agent, which its host would find in front of its terminal.
  vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
  return { runtime, handle: terminal.handle, writes }
}
