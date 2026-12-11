import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from '../../renderer/src/components/terminal-pane/agent-completion-coordinator'
import type { AgentCompletionCoordinatorOptions } from '../../renderer/src/components/terminal-pane/agent-completion-coordinator-types'
import { useAgentCompletionCoordinatorLifecycle } from '../../renderer/src/components/terminal-pane/agent-completion-coordinator-test-harness'
import * as transcriptReader from '../../shared/agent-hook-listener/transcript-reader'
import { AgentHookServer } from './server'
import { toAgentStatusIpcPayload } from './server/server-status-identity'
import { buildBody, PANE, type Body } from './server.test-fixtures'

const SESSION = 'fixture-copilot-session'
const LAUNCH = 'fixture-copilot-launch'
const NOW = 1_700_000_000_000
const transcriptEvent = (type: string, data: Record<string, unknown>) =>
  `${JSON.stringify({ type, data })}\n`
const startRecord = transcriptEvent('session.start', { sessionId: SESSION })
const promptRecord = transcriptEvent('user.message', { content: 'same prompt' })
const oldReply = transcriptEvent('assistant.message', { content: 'private previous reply' })
const lateReply = transcriptEvent('assistant.message', { content: 'Verified reply' })

class HookHost extends AgentHookServer {
  constructor() {
    super()
    this.server = createServer()
  }

  post(body: Body) {
    const normalized = this.normalizeLocalHookPayload('copilot', body)
    const { event } = normalized
    if (event && this.getAgentStatusDisposition(event.paneKey, event) === 'accept') {
      return this.applyLiveHookStatus('copilot', body, event, normalized)
    }
  }
}

function fixture(dir: string) {
  const path = join(dir, 'events.jsonl')
  writeFileSync(path, startRecord + promptRecord + oldReply + promptRecord)
  const host = new HookHost()
  const notify = vi.fn<AgentCompletionCoordinatorOptions['dispatchCompletion']>()
  const coordinator = createAgentCompletionCoordinator({
    paneKey: PANE,
    getPtyId: () => 'fixture-pty',
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    dispatchCompletion: notify,
    isLive: () => true
  })
  host.setListener((row) => coordinator.observeHookStatus(toAgentStatusIpcPayload(row)))
  const post = (payload: Record<string, unknown>, launchToken = LAUNCH) =>
    host.post(buildBody({ session_id: SESSION, ...payload }, { launchToken }))
  const open = (launchToken = LAUNCH) =>
    post({ hook_event_name: 'UserPromptSubmit', prompt: 'same prompt' }, launchToken)
  const stop = () => post({ hook_event_name: 'Stop', transcript_path: path })
  const row = () => host.getStatusSnapshotForPane(PANE)[0]
  const readReply = transcriptReader.readNewCopilotReply
  const read = vi.spyOn(transcriptReader, 'readNewCopilotReply')
  const poll = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      const before = read.mock.results.length
      await vi.advanceTimersByTimeAsync(50)
      for (const result of read.mock.results.slice(before)) {
        if (result.type === 'return') {
          await result.value.catch(() => undefined)
        }
      }
    }
  }
  return { host, notify, coordinator, path, post, open, stop, row, read, readReply, poll }
}

describe('Copilot completion across the hook host and renderer', () => {
  useAgentCompletionCoordinatorLifecycle()
  let dir: string
  let f: ReturnType<typeof fixture>

  beforeEach(() => {
    vi.setSystemTime(NOW)
    dir = mkdtempSync(join(tmpdir(), 'quirky-copilot-finish-'))
    f = fixture(dir)
  })

  afterEach(() => {
    f.coordinator.dispose()
    f.host.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps an immediate verified reply and announces it only once', () => {
    f.open()
    appendFileSync(f.path, lateReply)
    f.stop()
    expect(f.row()).toMatchObject({ lastAssistantMessage: 'Verified reply', turnEndedAt: NOW })
    expect(f.read).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_500)
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(
      'copilot',
      expect.objectContaining({
        agentStatus: expect.objectContaining({ lastAssistantMessage: 'Verified reply' })
      })
    )
  })

  it('reads a flushed partial line at 1450 ms, restates the original end, and does not notify again', async () => {
    f.open()
    f.post({ hook_event_name: 'PostToolUse', tool_result: { text_result_for_llm: 'tool output' } })
    appendFileSync(f.path, lateReply.slice(0, -4))
    f.stop()
    expect(f.row()).toMatchObject({
      state: 'done',
      turnEndedAt: NOW,
      turnEndDisposition: 'identified'
    })
    expect(f.row()?.lastAssistantMessage).toBeUndefined()
    await f.poll(8)
    f.stop() // Redelivery does not restart the window.
    f.post({ hook_event_name: 'SessionEnd' })
    await f.poll(20)
    expect(f.row()?.lastAssistantMessage).toBeUndefined()
    expect(f.notify).not.toHaveBeenCalled()

    appendFileSync(f.path, lateReply.slice(-4))
    await f.poll()
    expect(Date.now() - NOW).toBe(1_450)
    expect(f.row()).toMatchObject({ lastAssistantMessage: 'Verified reply', turnEndedAt: NOW })
    f.post({ hook_event_name: 'SessionEnd' })
    vi.advanceTimersByTime(50)
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(
      'copilot',
      expect.objectContaining({
        agentStatus: expect.objectContaining({
          lastAssistantMessage: 'Verified reply',
          turnEndedAt: NOW
        })
      })
    )
    f.stop()
    vi.advanceTimersByTime(3_000)
    expect(f.notify).toHaveBeenCalledTimes(1)
  })

  it('sends one contentless completion when nothing flushes within the window', async () => {
    f.open()
    f.stop()
    await f.poll(30)
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.notify.mock.calls[0]?.[1]?.agentStatus?.lastAssistantMessage).toBeUndefined()
    appendFileSync(f.path, lateReply)
    await f.poll(2)
    expect(f.row()?.lastAssistantMessage).toBeUndefined()
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.read).toHaveBeenCalledTimes(29)
  })

  it('leaves older sessionless Stop hooks on the existing completion path', async () => {
    f.open()
    f.post({ hook_event_name: 'stop', transcript_path: f.path, session_id: undefined })
    appendFileSync(f.path, lateReply)
    await f.poll(30)
    expect(f.row()?.lastAssistantMessage).toBeUndefined()
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.notify.mock.calls[0]?.[1]?.agentStatus?.lastAssistantMessage).toBeUndefined()
  })

  it.each(['next transcript turn', 'replacement file', 'foreign session', 'reader error'])(
    'does not publish an unowned reply after %s',
    async (change) => {
      if (change === 'foreign session') {
        writeFileSync(
          f.path,
          transcriptEvent('session.start', { sessionId: 'other' }) + promptRecord
        )
      }
      f.open()
      f.stop()
      if (change === 'next transcript turn') {
        appendFileSync(f.path, promptRecord + lateReply)
      } else if (change === 'replacement file') {
        renameSync(f.path, join(dir, 'previous.jsonl'))
        writeFileSync(f.path, startRecord + promptRecord + lateReply)
      } else if (change === 'foreign session') {
        appendFileSync(f.path, lateReply)
      } else {
        renameSync(f.path, join(dir, 'unavailable.jsonl'))
      }
      await f.poll()
      await f.poll(30)
      expect(f.row()?.lastAssistantMessage).toBeUndefined()
      expect(f.notify).toHaveBeenCalledTimes(1)
      expect(f.notify.mock.calls[0]?.[1]?.agentStatus?.lastAssistantMessage).toBeUndefined()
    }
  )

  it.each([
    'same-prompt new turn',
    'new launch restating done',
    'retired pane',
    'disabled hooks',
    'host stop',
    'cutoff'
  ])('discards an in-flight verified reply after %s', async (change) => {
    const release = Promise.withResolvers<void>()
    const readComplete = Promise.withResolvers<string | null | undefined>()
    f.read.mockImplementationOnce(async (scan, signal) => {
      try {
        const result = await f.readReply(scan, signal)
        readComplete.resolve(result)
        await release.promise
        return result
      } catch (error) {
        readComplete.reject(error)
        throw error
      }
    })
    f.open()
    f.stop()
    appendFileSync(f.path, lateReply)
    await vi.advanceTimersByTimeAsync(50)
    expect(await readComplete.promise).toBe('Verified reply')

    if (change === 'same-prompt new turn') {
      f.open()
    } else if (change === 'new launch restating done') {
      f.post({ hook_event_name: 'SessionEnd' }, 'replacement-launch')
      expect(f.row()).toMatchObject({ state: 'done', turnEndedAt: NOW })
    } else if (change === 'retired pane') {
      f.host.retirePaneAuthority(PANE)
      f.coordinator.resetCompletionState({ requireFreshWorking: true })
    } else if (change === 'disabled hooks') {
      f.host.setStatusHooksEnabled(false)
      f.coordinator.dispose()
    } else if (change === 'host stop') {
      f.host.stop({ keepStatus: true })
      f.coordinator.dispose()
    } else {
      vi.advanceTimersByTime(1_450)
    }

    release.resolve()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(f.row()?.lastAssistantMessage).toBeUndefined()
    if (change === 'cutoff' || change === 'new launch restating done') {
      expect(f.notify).toHaveBeenCalledTimes(1)
      expect(f.notify.mock.calls[0]?.[1]?.agentStatus?.lastAssistantMessage).toBeUndefined()
    } else {
      expect(f.notify).not.toHaveBeenCalled()
    }
  })
})
