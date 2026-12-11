import { afterEach, expect, it, vi } from 'vitest'
import { DaemonPtyRouter } from '../../../../../daemon/daemon-pty-router'
import { createAdapter } from '../../../../../daemon/daemon-pty-router-test-fixture'
import { resolveRemoteForegroundEvidence } from '../../../../../providers/agent-foreground-process'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START,
  AGENT_PROMPT_SUBMIT
} from '../../../../../../shared/agent-prompt-injection'
import type { RuntimeTerminalWait } from '../../../../../../shared/runtime-terminal-contracts'
import { createOrchestrationWorkerReleaseHarness } from './worker-release.test-support'

const h = createOrchestrationWorkerReleaseHarness()
const PTY = 'pty-omp'
const INCARNATION = 'omp-first'
const HANDLE = 'term_worker'
const TASK = 'inert foreground receipt fixture'
const ROOT = 100
let router: DaemonPtyRouter | undefined

afterEach(() => {
  router?.disposeRouterOnly()
  router = undefined
  h.cleanup()
})

async function fixture() {
  h.setup()
  const { runtime } = h
  vi.mocked(runtime.getOrchestrationDispatchAuthority).mockRestore()
  vi.mocked(runtime.getTerminalProcessIncarnation).mockRestore()
  vi.mocked(runtime.sendTerminalAgentPrompt).mockRestore()
  runtime.registerPreAllocatedHandleForPty(PTY, HANDLE)
  runtime.registerPty(PTY, 'repo::worktree', null, {
    tabId: 'tab_worker',
    leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    incarnationId: INCARNATION,
    agentLaunchAuthority: { launchToken: 'fixture-launch-token', launchAgent: 'omp' }
  })
  const current = createAdapter('current', [PTY])
  const legacy = createAdapter('legacy', ['unrelated'])
  vi.mocked(current.listProcesses).mockResolvedValue([
    { id: PTY, incarnationId: INCARNATION, rootProcessId: ROOT, cwd: '/fixture', title: 'omp' }
  ])
  const routed = new DaemonPtyRouter({ current, legacy: [legacy] })
  router = routed
  await routed.discoverLegacySessions()
  vi.mocked(legacy.listProcesses).mockRejectedValue(new Error('unrelated legacy inventory offline'))
  const foreground = resolveRemoteForegroundEvidence(
    { rootPid: ROOT, fallbackProcess: 'omp' },
    {
      ptyId: PTY,
      ptyIncarnationId: INCARNATION,
      authorityGeneration: 'fixture-daemon',
      observationEpoch: 1,
      capturedAgeMs: 0,
      platform: 'darwin'
    },
    [
      {
        pid: ROOT,
        ppid: 1,
        pgid: ROOT,
        tpgid: 200,
        stat: 'Ss',
        tty: 'ttys007',
        startTime: '1',
        command: '-zsh'
      },
      {
        pid: 200,
        ppid: ROOT,
        pgid: 200,
        tpgid: 200,
        stat: 'S+',
        tty: 'ttys007',
        startTime: '2',
        command: '/fixture/bin/omp'
      }
    ]
  )
  vi.mocked(current.inspectProcess).mockResolvedValue({
    foregroundProcess: 'omp',
    hasChildProcesses: true,
    foregroundProcessEvidence: foreground
  })
  const writes: { id: string; data: string }[] = []
  const kill = vi.fn(() => true)
  runtime.setPtyController({
    write: (id, data) => {
      writes.push({ id, data })
      runtime.onPtyData(id, '\x1b]9999;{"state":"working","agentType":"omp"}\x07', Date.now())
      return true
    },
    kill,
    getForegroundProcess: (id) => routed.getForegroundProcess(id),
    inspectProcess: (id, options) => routed.inspectProcess(id, options),
    listProcesses: () => routed.listProcesses()
  })
  const ready = h.deferred<RuntimeTerminalWait>()
  vi.mocked(runtime.waitForTerminal).mockReturnValue(ready.promise)
  const task = h.db.createTask({ spec: TASK, runId: h.activeRunId })
  return {
    current,
    foreground,
    kill,
    routed,
    writes,
    start: () =>
      h.call('orchestration.workerStart', { task: task.id, from: 'term_coord', agent: 'omp' }),
    ready: () =>
      ready.resolve({
        handle: HANDLE,
        condition: 'tui-idle',
        satisfied: true,
        status: 'running',
        exitCode: null
      })
  }
}

it('dispatches once when the exact new OMP foreground is live but unrelated inventory fails', async () => {
  const pane = await fixture()
  await expect(pane.routed.listProcesses()).rejects.toThrow('unrelated legacy inventory offline')
  expect(pane.foreground).toMatchObject({ verdict: 'live', processName: 'omp' })
  const receipt = pane.start()
  await vi.waitFor(() => expect(h.runtime.waitForTerminal).toHaveBeenCalled())
  expect(pane.writes).toEqual([])
  pane.ready()

  await expect(receipt).resolves.toMatchObject({
    state: 'ready',
    effects: expect.arrayContaining([
      { kind: 'dispatch_input', role: 'agent', id: HANDLE, state: 'accepted' }
    ]),
    prompt: { stages: expect.arrayContaining(['input_accepted']) }
  })
  expect(pane.writes).toHaveLength(1)
  expect(pane.writes[0]?.id).toBe(PTY)
  expect(pane.writes[0]?.data.startsWith(AGENT_PROMPT_BRACKETED_PASTE_START)).toBe(true)
  expect(pane.writes[0]?.data).toContain(TASK)
  expect(
    pane.writes[0]?.data.endsWith(AGENT_PROMPT_BRACKETED_PASTE_END + AGENT_PROMPT_SUBMIT)
  ).toBe(true)
  expect(pane.kill).not.toHaveBeenCalled()
  expect(h.runtime.closeTerminal).not.toHaveBeenCalled()
})
