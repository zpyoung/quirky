import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../shared/automations-types'
import { AUTOMATION_AGENT_INTERRUPTED_ERROR } from '../../shared/automation-run-interrupted'
import { AgentHookServer } from '../agent-hooks/server'
import { buildBody, PANE, type Body } from '../agent-hooks/server.test-fixtures'
import { createRuntimeAutomationRunTerminalObserver } from '../automations/runtime-terminal-run-observer'
import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import { complete, idle, startAsync } from './agent-status-subagent-event-fixtures'

const SESSION = 'fixture-pi-session'
const LAUNCH = 'fixture-pi-launch'
const NOW = 1_700_000_000_000
const busy = { isIdle: () => false }
const sessionManager = {
  getSessionId: () => SESSION,
  getSessionFile: () => '/fixture/pi-session.jsonl'
}

class HookHost extends AgentHookServer {
  post(body: Body, source: 'pi' | 'omp' = 'pi') {
    const { event, onAccepted } = this.normalizeLocalHookPayload(source, body)
    if (event && this.getAgentStatusDisposition(PANE, event) === 'accept') {
      return this.applyNormalizedStatus(event, onAccepted)
    }
  }
}

function fixture() {
  const host = new HookHost()
  const frames: Body[] = []
  const heldDelivery = Promise.withResolvers<void>()
  let holdNext = false
  const extension = createAgentStatusExtensionHarness({
    kind: 'pi',
    env: {
      QUIRKY_PANE_KEY: PANE,
      QUIRKY_WORKTREE_ID: 'wt-1',
      QUIRKY_AGENT_LAUNCH_TOKEN: LAUNCH,
      QUIRKY_AGENT_HOOK_ENV: 'production',
      QUIRKY_AGENT_HOOK_VERSION: ''
    },
    existsSync: () => true,
    fetchImpl: async (_url, init) => {
      const body: Body = JSON.parse(String(init?.body))
      frames.push(body)
      if (holdNext) {
        holdNext = false
        await heldDelivery.promise
      }
      host.post(body)
      return { ok: true }
    }
  })
  const row = () => host.getStatusSnapshotForPane(PANE)[0]
  const step = async (name: string, event: unknown = { type: name }, isIdle = busy) => {
    await extension.callHook(name, event, { ...isIdle, sessionManager })
    await vi.advanceTimersByTimeAsync(0)
  }
  const open = async () => {
    await step('before_agent_start', { type: 'before_agent_start', prompt: 'same prompt' })
    await step('agent_start')
  }
  const message = async (stopReason: string, errorMessage?: string) => {
    const reply = { role: 'assistant', content: [], stopReason, errorMessage }
    await step('message_end', { type: 'message_end', message: reply })
    return reply
  }
  const end = (reply: unknown) => step('agent_end', { type: 'agent_end', messages: [reply] })
  const settle = () => step('agent_settled', { type: 'agent_settled' }, idle)
  const observe = (sentAt: number) => {
    const observer = createRuntimeAutomationRunTerminalObserver(
      {
        getTerminalHandleForPaneKey: () => 'fixture-terminal',
        waitForTerminal: async () => ({ satisfied: true }),
        readTerminal: async () => ({ tail: ['interrupted'] })
      },
      {
        getAgentStatusRowsForPane: (paneKey) => host.getStatusSnapshotForPane(paneKey),
        agentCommandsForRun: () => ['pi']
      }
    )
    // SAFETY: this observer reads only the pane key and dispatch time from the run.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const run = { terminalPaneKey: PANE, startedAt: sentAt, dispatchedAt: sentAt } as AutomationRun
    return observer.observeCompletion('fixture-terminal', {
      signal: new AbortController().signal,
      run
    })
  }
  return {
    extension,
    frames,
    host,
    row,
    step,
    open,
    message,
    end,
    settle,
    observe,
    holdNext: () => {
      holdNext = true
    },
    release: async () => {
      heldDelivery.resolve()
      await vi.advanceTimersByTimeAsync(0)
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('Pi provider settlement at the runtime status caller', () => {
  it('records a typed abort as dispatch_failed and the next same-text reply as completed', async () => {
    const f = fixture()
    await f.step('session_start')
    await f.open()
    await f.end(await f.message('aborted'))
    expect(f.row()?.state).toBe('working')
    await f.settle()
    expect(f.row()).toMatchObject({ state: 'done', interrupted: true })
    expect(f.row()?.turnCompletedAt).toBeUndefined()
    expect(await f.observe(NOW)).toMatchObject({
      status: 'dispatch_failed',
      error: AUTOMATION_AGENT_INTERRUPTED_ERROR
    })
    const [abortedFrame] = f.frames.slice(-1)

    await vi.advanceTimersByTimeAsync(1)
    await f.open()
    const start = f.row()
    expect(start).toMatchObject({ state: 'working', prompt: 'same prompt' })
    if (!abortedFrame) throw new Error('missing aborted frame')
    f.host.post(abortedFrame)
    expect(f.row()).toEqual(start)
    await f.end(await f.message('stop'))
    await f.settle()
    const success = f.row()
    expect(success).toMatchObject({ state: 'done', turnCompletedAt: NOW + 1 })
    expect(success?.interrupted).toBeUndefined()
    f.host.post(abortedFrame)
    expect(f.row()).toEqual(success)
    expect(await f.observe(NOW + 1)).toMatchObject({ status: 'completed', error: null })
  })

  it('ignores stale or untyped activity and foreign hook claims before an exact settle', async () => {
    const f = fixture()
    await f.step('session_start')
    await f.open()
    const oldReply = await f.message('aborted')
    await f.end(oldReply)
    await f.open()
    await f.settle() // Older agent_settled after a sibling extension started the next run.
    await f.end(oldReply)
    await f.step('agent_end', { messages: [oldReply] })
    await f.settle()
    const working = f.row()
    expect(working?.state).toBe('working')

    const opening = f.frames.at(-1)
    const key = opening?.payload.pi_turn_id
    expect(key).toEqual(expect.any(String))
    const verdict = {
      hook_event_name: 'agent_end',
      session_id: SESSION,
      session_file: '/fixture/pi-session.jsonl',
      pi_turn_id: key,
      pi_stop_reason: 'aborted'
    }
    for (const body of [
      buildBody(verdict, { launchToken: 'old-launch' }),
      buildBody({ ...verdict, session_id: 'foreign-session' }, { launchToken: LAUNCH }),
      buildBody({ ...verdict, pi_turn_id: undefined, interrupted: true }, { launchToken: LAUNCH }),
      buildBody({ ...verdict, pi_stop_reason: 'aborted by user' }, { launchToken: LAUNCH })
    ]) {
      expect(f.host.post(body)).toBeUndefined()
      expect(f.row()).toEqual(working)
    }
    await f.end(await f.message('length'))
    await f.settle()
    expect(f.row()).toMatchObject({ state: 'done', turnCompletedAt: NOW })
    expect(f.row()?.interrupted).toBeUndefined()

    expect(f.host.post(buildBody(verdict, { launchToken: LAUNCH }))).toBeUndefined()
    expect(f.row()?.interrupted).toBeUndefined()
  })

  it('does not infer cancellation from a Pi error message', async () => {
    const f = fixture()
    await f.open()
    await f.end(await f.message('error', 'The operation was aborted.'))
    await f.settle()
    expect(f.row()?.state).toBe('done')
    expect(f.row()?.interrupted).toBeUndefined()
    expect(f.row()?.turnCompletedAt).toBeUndefined()
  })

  it('delivers a coalesced fast reply after its opening event', async () => {
    const f = fixture()
    f.holdNext()
    await f.step('session_start')
    await f.open()
    await f.end(await f.message('stop'))
    await f.settle()
    expect(f.row()).toBeUndefined()
    await f.release()
    expect(f.row()).toMatchObject({ state: 'done', turnCompletedAt: NOW })
    expect(await f.observe(NOW)).toMatchObject({ status: 'completed' })
  })

  it('retains an already recorded abort through a held child and reload', async () => {
    const f = fixture()
    await f.step('session_start')
    await f.open()
    startAsync(f.extension, 'child-run', 'scout')
    await f.end(await f.message('aborted'))
    await f.settle()
    expect(f.row()).toMatchObject({ state: 'working', subagents: [expect.any(Object)] })
    await f.extension.reloadPi()
    await f.step('session_start', { type: 'session_start', reason: 'reload' })
    complete(f.extension, 'child-run')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.row()).toMatchObject({ state: 'done', interrupted: true })
  })
})
