import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { EffectNotStartedError } from './plugin-job-effects'
import { pluginWorkflowPorts } from './plugin-workflow-ports'
import { operationDigest } from './plugin-workflow-store'

const host = vi.hoisted(() => ({ send: vi.fn(), launch: vi.fn() }))
const record = {
  sessionId: 'source',
  provider: 'claude',
  sleptAt: 1,
  location: {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    workspaceKind: 'worktree',
    workspaceId: 'repo::/work'
  },
  lease: { runtimeFence: 1 }
}
vi.mock('../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    send: host.send,
    deps: { store: { listRecords: () => [record], getRecord: () => record } }
  })
}))
vi.mock('../agent-launch/agent-launch-executor', () => ({ executeAgentLaunch: host.launch }))

const runtime = {
  listProjects: () => [],
  showTerminalWorkspaceLaunchScope: async () => ({ id: 'repo::/work', path: '/work' })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these two methods are all the ports reach before the mocked launch and send.
const ports = pluginWorkflowPorts(runtime as unknown as QuirkyRuntimeService)
const session = operationDigest(['repo', record.sessionId])
const check = () => {}

async function failure(effect: Promise<unknown>) {
  return effect.then(
    () => {
      throw new Error('Expected the effect to fail')
    },
    (error: unknown) => error
  )
}

beforeEach(() => {
  host.send.mockReset()
  host.launch.mockReset()
  vi.stubEnv('QUIRKY_PLUGIN_REVIEW_AGENT', 'claude')
})

describe('which failures the ports report as never sent', () => {
  it('reports a refused source as never sent', async () => {
    for (const effect of [
      ports.start('repo', 'unknown', 'prompt', check),
      ports.message('repo', 'unknown', 'prompt', check)
    ]) {
      expect(await failure(effect)).toBeInstanceOf(EffectNotStartedError)
    }
    expect(host.send).not.toHaveBeenCalled()
    expect(host.launch).not.toHaveBeenCalled()
  })

  it.each([
    ['is refused', () => host.send.mockResolvedValue({ ok: false })],
    ['throws', () => host.send.mockRejectedValue(new Error('lost'))]
  ])('leaves a send that %s unproven', async (_name, answer) => {
    answer()
    const error = await failure(ports.message('repo', session, 'prompt', check))
    expect(error).not.toBeInstanceOf(EffectNotStartedError)
    expect(host.send).toHaveBeenCalledTimes(1)
  })

  it('leaves a launch that throws unproven', async () => {
    host.launch.mockRejectedValue(new Error('lost'))
    const error = await failure(ports.start('repo', session, 'prompt', check))
    expect(error).not.toBeInstanceOf(EffectNotStartedError)
    expect(host.launch).toHaveBeenCalledTimes(1)
  })
})
