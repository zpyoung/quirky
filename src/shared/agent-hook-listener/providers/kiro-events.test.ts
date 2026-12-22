import { beforeEach, describe, expect, it } from 'vitest'
import { hookPane } from '../../agent-hook-listener-test-harness'
import { isNewTurnEvent } from '../provider-event-routing'

// Payload shapes copied from a live kiro-cli 2.28 TUI run with hooks on a custom agent.
const base = { cwd: '/tmp/ws', session_id: 'f6fe70d7-a1b2-4c3d-9e8f-001122334455' }

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('kiro')
})

const send = (name: string, extra: Record<string, unknown> = {}) =>
  pane.accept({ ...base, hook_event_name: name, ...extra })

describe('normalizeKiroEvent', () => {
  it('lands an idle row when the agent spawns', () => {
    expect(send('agentSpawn')?.payload).toMatchObject({ state: 'done', agentType: 'kiro' })
  })

  it('reports a prompt as working and stop as done with the final reply', () => {
    expect(send('userPromptSubmit', { prompt: 'read note.txt' })?.payload).toMatchObject({
      state: 'working',
      prompt: 'read note.txt'
    })

    expect(send('stop', { assistant_response: 'hello' })?.payload).toMatchObject({
      state: 'done',
      prompt: 'read note.txt',
      lastAssistantMessage: 'hello'
    })
  })

  it('surfaces the running tool while working', () => {
    send('userPromptSubmit', { prompt: 'read it' })
    const call = {
      tool_name: 'read',
      tool_input: { operations: [{ mode: 'Line', path: '/tmp/ws/note.txt' }] }
    }
    expect(send('preToolUse', call)?.payload).toMatchObject({ state: 'working', toolName: 'read' })

    const post = send('postToolUse', { ...call, tool_response: { items: [{ Text: 'hello' }] } })
    expect(post?.payload.state).toBe('working')
  })

  it("ignores names neither engine fires, and V3's lazy SessionStart", () => {
    // Why: Kiro's docs spell V3 triggers PromptSubmit/AgentStop, but 2.27 never fires them.
    for (const name of ['PromptSubmit', 'AgentStop', 'SessionStart', 'SomethingElse']) {
      expect(send(name)).toBeNull()
    }
  })
})

// Shapes captured from kiro-cli 2.27.0 (`chat --tui --v3`) running Quirky's standalone
// `~/.kiro/hooks/*.json` file: Claude's PascalCase names, a `sess_` id, and no final reply.
const V3_SESSION_ID = 'sess_966a9c85-10a0-4a38-8fd0-91dbeffb032b'

const v3 = (name: string, extra: Record<string, unknown> = {}) =>
  send(name, { session_id: V3_SESSION_ID, cwd: 'C:\\Users\\dev\\project', ...extra })

describe('normalizeKiroEvent with the V3 engine', () => {
  it('opens a turn on UserPromptSubmit, not on the SessionStart just before it', () => {
    expect(isNewTurnEvent('kiro', 'UserPromptSubmit')).toBe(true)
    expect(isNewTurnEvent('kiro', 'SessionStart')).toBe(false)
    expect(v3('SessionStart')).toBeNull()

    const prompt = 'Run the shell command: echo probe-ok'
    expect(v3('UserPromptSubmit', { prompt })?.payload).toMatchObject({
      state: 'working',
      agentType: 'kiro',
      prompt
    })
  })

  it('names the running tool and keeps a string tool_response as tool output', () => {
    v3('UserPromptSubmit', { prompt: 'echo it' })
    const call = { tool_name: 'execute_pwsh', tool_input: { command: 'echo probe-ok' } }
    expect(v3('PreToolUse', call)?.payload).toMatchObject({
      state: 'working',
      toolName: 'execute_pwsh'
    })

    expect(v3('PostToolUse', { ...call, tool_response: 'probe-ok' })?.payload).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'probe-ok',
      lastAssistantMessageIsToolOutput: true
    })
  })

  it('reports done on Stop and SessionEnd, which carry no final reply', () => {
    v3('UserPromptSubmit', { prompt: 'finish' })
    for (const name of ['Stop', 'SessionEnd']) {
      expect(v3(name)?.payload).toMatchObject({
        state: 'done',
        agentType: 'kiro',
        prompt: 'finish'
      })
    }
  })
})
