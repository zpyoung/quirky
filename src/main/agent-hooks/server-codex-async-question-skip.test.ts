import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals, agentHookServer } from './server'
import { buildBody, PANE } from './server.test-fixtures'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { sendTerminalStreamInput } from '../runtime/rpc/methods/terminal/terminal-input-delivery'

const { getCohortAtEmitMock, trackMock } = vi.hoisted(() => ({
  getCohortAtEmitMock: vi.fn(),
  trackMock: vi.fn()
}))

vi.mock('../telemetry/client', () => ({ track: trackMock }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: getCohortAtEmitMock }))

beforeEach(() => {
  _internals.resetCachesForTests()
  getCohortAtEmitMock.mockReturnValue({ nth_repo_added: 2 })
})

afterEach(() => vi.restoreAllMocks())

async function postCodexHook(
  server: AgentHookServer,
  payload: Record<string, unknown>
): Promise<void> {
  const env = server.buildPtyEnv()
  const response = await fetch(`http://127.0.0.1:${env.QUIRKY_AGENT_HOOK_PORT}/hook/codex`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quirky-Agent-Hook-Token': env.QUIRKY_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify(buildBody({ turn_id: 'turn-1', ...payload }))
  })
  expect(response.status).toBe(204)
}

const QUESTIONS = {
  questions: [{ title: 'Which database?' }, { title: 'Which table name?' }]
}

function skip(server: AgentHookServer): boolean {
  const baseline = server.getStatusSnapshotForPane(PANE)[0]
  return server.inferQuestionAnswered({
    paneKey: PANE,
    baselineUpdatedAt: baseline?.receivedAt ?? 0,
    baselineStateStartedAt: baseline?.stateStartedAt ?? 0,
    baselinePrompt: baseline?.prompt ?? '',
    baselineAgentType: 'codex',
    codexSkip: true
  })
}

describe('skipping a Codex async question', () => {
  it('drops one question per skip and returns the row to working after the last', async () => {
    const server = new AgentHookServer()
    await server.start({ env: 'production' })
    try {
      await postCodexHook(server, { hook_event_name: 'UserPromptSubmit', prompt: 'Set up a db' })
      await postCodexHook(server, {
        hook_event_name: 'PreToolUse',
        tool_name: 'request_user_input_async',
        tool_input: QUESTIONS,
        tool_use_id: 'call_1'
      })
      expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('waiting')

      expect(skip(server)).toBe(true)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('waiting')
      expect(skip(server)).toBe(true)
      const settled = server.getStatusSnapshotForPane(PANE)[0]
      expect(settled?.state).toBe('working')
      expect(settled?.interactivePrompt).toBeUndefined()
      expect(skip(server)).toBe(false)
    } finally {
      server.stop()
    }
  })

  it('only advances the owning host’s question queue after an accepted remote key', async () => {
    const runtime = new QuirkyRuntimeService()
    const terminal = 'test-terminal'
    let pane: string | null = PANE
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation(() => pane)
    const write = vi.spyOn(runtime, 'sendTerminal')
    await agentHookServer.start({ env: 'production' })
    try {
      await postCodexHook(agentHookServer, {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Set up a db'
      })
      await postCodexHook(agentHookServer, {
        hook_event_name: 'PreToolUse',
        tool_name: 'request_user_input_async',
        tool_input: QUESTIONS,
        tool_use_id: 'call_1'
      })
      const input = { terminal, text: '\u001d', client: undefined, isMobile: false }
      write.mockResolvedValueOnce({ handle: terminal, accepted: false, bytesWritten: 0 })
      await expect(sendTerminalStreamInput(runtime, input)).resolves.toBe('rejected')
      expect(agentHookServer.getStatusSnapshotForPane(PANE)[0]?.interactivePrompt).toContain(
        'Which database?'
      )

      const accepted = { handle: terminal, accepted: true, bytesWritten: 1 }
      write.mockResolvedValue(accepted)
      write.mockImplementationOnce(async () => {
        pane = null
        return accepted
      })
      await expect(sendTerminalStreamInput(runtime, input)).resolves.toBe('delivered')
      expect(agentHookServer.getStatusSnapshotForPane(PANE)[0]?.interactivePrompt).toContain(
        'Which database?'
      )
      pane = PANE

      await expect(sendTerminalStreamInput(runtime, input)).resolves.toBe('delivered')
      const waiting = agentHookServer.getStatusSnapshotForPane(PANE)[0]
      expect(waiting?.state).toBe('waiting')
      expect(waiting?.interactivePrompt).toContain('Which table name?')

      await expect(sendTerminalStreamInput(runtime, input)).resolves.toBe('delivered')
      const settled = agentHookServer.getStatusSnapshotForPane(PANE)[0]
      expect(settled?.state).toBe('working')
      expect(settled?.interactivePrompt).toBeUndefined()
    } finally {
      agentHookServer.stop()
    }
  })
})
