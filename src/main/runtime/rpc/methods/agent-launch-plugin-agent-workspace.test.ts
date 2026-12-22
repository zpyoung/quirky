/** `agent.launch` of a plugin agent's chat into a workspace the launch itself creates. */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentRoster } from '../../structured-agent-roster'
import { TEST_PI_AGENT, testPluginRegistration } from '../../structured-agent-roster.test-support'
import { methodNamed, rpcContext, runtimeStub } from './agent-launch.test-fixture'

const createStructuredSession = vi.fn(async (_args: Record<string, unknown>) => ({
  ok: true as const,
  value: { sessionId: 'sess-1' }
}))

vi.mock('./structured-agent-session-create', () => ({
  createStructuredAgentSessionForWorktree: (args: Record<string, unknown>) =>
    createStructuredSession(args)
}))

const { AGENT_LAUNCH_METHODS } = await import('./agent-launch')
const AGENT_LAUNCH = methodNamed(AGENT_LAUNCH_METHODS, 'agent.launch')

function launch(target: unknown) {
  const runtime = Object.assign(runtimeStub(), {
    selectCreatedMobileSessionTabForClient: vi.fn(() => true)
  })
  const params = AGENT_LAUNCH.params.parse({ agent: TEST_PI_AGENT, surface: 'chat', target })
  return { runtime, result: AGENT_LAUNCH.handler(params, rpcContext(runtime, {})) }
}

beforeAll(() => structuredAgentRoster.add(testPluginRegistration()))
afterAll(() => structuredAgentRoster.remove(TEST_PI_AGENT))
beforeEach(() => createStructuredSession.mockClear())

describe("a plugin agent's chat in a workspace of its own", () => {
  it('creates the git worktree with no terminal agent recorded or started', async () => {
    const { runtime, result } = launch({
      kind: 'create-worktree',
      create: { repo: 'id:repo-1', name: 'task' }
    })

    await expect(result).resolves.toMatchObject({
      worktreeId: 'wt-new',
      outcome: { kind: 'structured' }
    })
    const created = runtime.createManagedWorktree.mock.calls[0]?.[0]
    expect(created?.createdWithAgent).toBeUndefined()
    expect(created?.startupAgent).toBeUndefined()
    expect(createStructuredSession).toHaveBeenCalledWith(
      expect.objectContaining({ agent: TEST_PI_AGENT, worktree: 'id:wt-new' })
    )
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })

  it('creates the folder workspace and starts the chat in it', async () => {
    const { runtime, result } = launch({
      kind: 'create-folder-workspace',
      create: { projectGroupId: 'group-1', name: 'notes' }
    })

    await expect(result).resolves.toMatchObject({
      worktreeId: 'folder:fw-new',
      outcome: { kind: 'structured' }
    })
    expect(runtime.createFolderWorkspace.mock.calls[0]?.[0]?.createdWithAgent).toBeUndefined()
    expect(createStructuredSession).toHaveBeenCalledWith(
      expect.objectContaining({ agent: TEST_PI_AGENT, worktree: 'id:folder:fw-new' })
    )
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })
})
