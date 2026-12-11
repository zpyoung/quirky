import { afterEach, expect, it, vi } from 'vitest'
import { DaemonPtyRouter } from '../../../../../daemon/daemon-pty-router'
import { createAdapter } from '../../../../../daemon/daemon-pty-router-test-fixture'
import { resolveRemoteForegroundEvidence } from '../../../../../providers/agent-foreground-process'
import type { PtyProcessInspection } from '../../../../../providers/pty-process-inspection'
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
  if (foreground.verdict !== 'live') {
    throw new Error(`Fixture does not prove a live foreground: ${foreground.reason}`)
  }
  const inspection = {
    foregroundProcess: 'omp',
    hasChildProcesses: true,
    foregroundProcessEvidence: foreground
  }
  vi.mocked(current.inspectProcess).mockResolvedValue(inspection)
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
    inspection,
    kill,
    routed,
    writes,
    task,
    start: (timeoutMs = 60_000) =>
      h.call('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        agent: 'omp',
        timeoutMs
      }),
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

type Pane = Awaited<ReturnType<typeof fixture>>

async function expectPreAcceptanceRefusal(
  pane: Pane,
  receipt: Promise<unknown>,
  lastError = 'agent_not_in_foreground'
): Promise<void> {
  const result = await receipt
  expect(result).toMatchObject({ state: 'failed', failedStage: 'dispatch_input', lastError })
  expect(result).not.toHaveProperty('prompt')
  const dispatch = h.db.getDispatchContext(pane.task.id)
  const resource = dispatch && h.db.getWorkerTerminalResourceByOwner(dispatch.id)
  expect(resource?.release_state).toBe('not_requested')
  expect(pane.writes).toEqual([])
  expect(pane.kill).not.toHaveBeenCalled()
  expect(h.runtime.closeTerminal).not.toHaveBeenCalled()
}

it('dispatches once when the exact new OMP foreground is live but unrelated inventory fails', async () => {
  const pane = await fixture()
  await expect(pane.routed.listProcesses()).rejects.toThrow('unrelated legacy inventory offline')
  const inspection = h.deferred<PtyProcessInspection>()
  vi.mocked(pane.current.inspectProcess).mockReturnValueOnce(inspection.promise)
  const receipt = pane.start()
  await vi.waitFor(() => expect(h.runtime.waitForTerminal).toHaveBeenCalled())
  expect(pane.writes).toEqual([])
  expect(pane.current.inspectProcess).not.toHaveBeenCalled()
  pane.ready()
  await vi.waitFor(() =>
    expect(pane.current.inspectProcess).toHaveBeenCalledWith(PTY, {
      expectedIncarnationId: INCARNATION
    })
  )
  expect(pane.writes).toEqual([])
  inspection.resolve(pane.inspection)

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

  const another = h.db.createTask({
    spec: 'Do not replace the dispatched task',
    runId: h.activeRunId
  })
  await expect(
    h.call('orchestration.workerStart', { task: another.id, from: 'term_coord', terminal: HANDLE })
  ).rejects.toMatchObject({
    code: 'dispatch_inactive',
    message: expect.stringContaining('already working')
  })
  expect(pane.writes).toHaveLength(1)
})

it.each([
  ['name only', () => undefined],
  ['stale capture', (match) => ({ ...match, capturedAgeMs: 10_000 })],
  ['different PTY', (match) => ({ ...match, ptyId: 'neighbor' })],
  ['different incarnation', (match) => ({ ...match, ptyIncarnationId: 'previous' })],
  ['different agent', (match) => ({ ...match, processName: 'pi' })],
  ['shell foreground', (match) => ({ ...match, processName: null })],
  [
    'unknown foreground',
    (match) => ({ ...match, verdict: 'unverifiable' as const, reason: 'process_table_unreadable' })
  ]
] satisfies [
  string,
  (
    match: Pane['inspection']['foregroundProcessEvidence']
  ) => PtyProcessInspection['foregroundProcessEvidence']
][])('does not dispatch on %s even when the cached name says OMP', async (_label, evidence) => {
  const pane = await fixture()
  vi.mocked(pane.current.inspectProcess).mockResolvedValueOnce({
    ...pane.inspection,
    foregroundProcessEvidence: evidence(pane.inspection.foregroundProcessEvidence)
  })
  const receipt = pane.start()
  pane.ready()
  await expectPreAcceptanceRefusal(pane, receipt)
  expect(pane.current.inspectProcess).toHaveBeenCalledOnce()
})

it('does not dispatch after the readiness deadline', async () => {
  const pane = await fixture()
  const receipt = pane.start(5_000)
  await vi.waitFor(() => expect(h.runtime.waitForTerminal).toHaveBeenCalled())
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_001)
  pane.ready()
  await expectPreAcceptanceRefusal(pane, receipt)
  expect(pane.current.inspectProcess).not.toHaveBeenCalled()
})

it('expires an outstanding proof and never writes when it eventually resolves', async () => {
  const pane = await fixture()
  const inspection = h.deferred<PtyProcessInspection>()
  vi.mocked(pane.current.inspectProcess).mockReturnValueOnce(inspection.promise)
  const receipt = pane.start(5_000)
  pane.ready()
  await vi.waitFor(() => expect(pane.current.inspectProcess).toHaveBeenCalled())
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_001)
  inspection.resolve(pane.inspection)
  await expectPreAcceptanceRefusal(pane, receipt)
})

it('ignores exact proof that arrives after a competing input', async () => {
  const pane = await fixture()
  const inspection = h.deferred<PtyProcessInspection>()
  vi.mocked(pane.current.inspectProcess).mockReturnValueOnce(inspection.promise)
  const receipt = pane.start()
  pane.ready()
  await vi.waitFor(() => expect(pane.current.inspectProcess).toHaveBeenCalled())
  h.runtime.terminalRunFacts.recordInput(PTY, 'driving', 'another input owns this composer')
  inspection.resolve(pane.inspection)
  await expectPreAcceptanceRefusal(pane, receipt, 'terminal_guard_not_writable')
})

it('does not pass an outstanding proof on to a replacement behind the same PTY id', async () => {
  const pane = await fixture()
  const inspection = h.deferred<PtyProcessInspection>()
  vi.mocked(pane.current.inspectProcess).mockReturnValueOnce(inspection.promise)
  const receipt = pane.start()
  pane.ready()
  await vi.waitFor(() => expect(pane.current.inspectProcess).toHaveBeenCalled())
  h.runtime.registerPty(PTY, 'repo::worktree', null, {
    tabId: 'tab_worker',
    leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    incarnationId: 'omp-successor'
  })
  inspection.resolve(pane.inspection)
  await expectPreAcceptanceRefusal(pane, receipt, 'terminal_handle_stale')
})
