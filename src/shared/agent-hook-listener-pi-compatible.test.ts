import { beforeEach, describe, expect, it } from 'vitest'
import { hookPane, PANE_KEY, SCRIPT_ENVELOPE } from './agent-hook-listener-test-harness'

let pi: ReturnType<typeof hookPane>
let omp: ReturnType<typeof hookPane>
let prime: ReturnType<typeof hookPane>

beforeEach(() => {
  pi = hookPane('pi')
  omp = hookPane('omp', pi.state)
  prime = hookPane('prime-agent', pi.state)
})

const hook = (hook_event_name: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name,
  ...extra
})
const toolCall = (tool_name: string, tool_input?: unknown) =>
  hook('tool_call', { tool_name, ...(tool_input === undefined ? {} : { tool_input }) })
const wired = (pane: ReturnType<typeof hookPane>, payload: Record<string, unknown>) =>
  pane.post(payload, SCRIPT_ENVELOPE)?.payload
const piRow = (payload: Record<string, unknown>) => wired(pi, payload)
const oneQuestion = (question: string, options: unknown[]) => ({
  questions: [{ question, options }]
})

describe('shared agent-hook-listener', () => {
  it.each([
    ['tool_call', oneQuestion('What is your priority?', ['A', 'B', 'C'])],
    ['tool_execution_start', oneQuestion('Pick a path', ['path-1', 'path-2'])]
  ])('maps Pi %s ask_user_question to blocked with interactivePrompt', (event, questions) => {
    const blocked = piRow(hook(event, { tool_name: 'ask_user_question', tool_input: questions }))
    expect(blocked).toMatchObject({
      state: 'blocked',
      agentType: 'pi',
      toolName: 'ask_user_question'
    })
    expect(blocked?.interactivePrompt).toBe(JSON.stringify(questions))
  })

  it('keeps Pi regular tool_call notifications as working', () => {
    const working = piRow(toolCall('bash', { command: 'git status' }))
    expect(working).toMatchObject({
      state: 'working',
      agentType: 'pi',
      toolName: 'bash',
      toolInput: 'git status'
    })
    expect(working?.interactivePrompt).toBeUndefined()
  })

  it('keeps Pi ask_user_question blocked when tool_input is missing', () => {
    const blocked = piRow(toolCall('ask_user_question'))
    expect(blocked).toMatchObject({
      state: 'blocked',
      agentType: 'pi',
      toolName: 'ask_user_question'
    })
    expect(blocked?.interactivePrompt).toBeUndefined()
  })

  it('clears Pi ask_user_question blocked once the tool_execution_end arrives', () => {
    const questions = oneQuestion('Ship it?', ['yes', 'no'])
    expect(piRow(toolCall('ask_user_question', questions))).toMatchObject({
      state: 'blocked',
      interactivePrompt: JSON.stringify(questions)
    })

    // Why: the answered question must leave the blocked/needs-attention state so
    // the notification and attention sort clear; tool_execution_end is working.
    const cleared = piRow(hook('tool_execution_end', { tool_name: 'ask_user_question' }))
    expect(cleared?.state).toBe('working')
    expect(cleared?.interactivePrompt).toBeUndefined()
  })

  const pendingAsk = toolCall('ask_user_question', oneQuestion('Pick', ['a', 'b']))

  it('marks Pi done when agent_end follows an ask_user_question block', () => {
    piRow(pendingAsk)
    const done = piRow(hook('agent_end'))
    expect(done?.state).toBe('done')
    expect(done?.interactivePrompt).toBeUndefined()
  })

  it('clears the ask_user_question interactivePrompt when a regular Pi tool runs next', () => {
    piRow(pendingAsk)
    // Why: a follow-up regular tool must not inherit the prior question's blocked
    // state or its live interactivePrompt card.
    const working = piRow(toolCall('bash', { command: 'ls' }))
    expect(working).toMatchObject({
      state: 'working',
      agentType: 'pi',
      toolName: 'bash',
      toolInput: 'ls'
    })
    expect(working?.interactivePrompt).toBeUndefined()
  })

  it('normalizes OMP Pi-compatible hooks with OMP attribution', () => {
    const started = wired(omp, hook('before_agent_start', { prompt: 'wire omp status' }))
    expect(started).toMatchObject({
      state: 'working',
      prompt: 'wire omp status',
      agentType: 'omp'
    })

    const tool = wired(omp, toolCall('bash', { command: 'pnpm test' }))
    expect(tool).toMatchObject({
      state: 'working',
      prompt: 'wire omp status',
      agentType: 'omp',
      toolName: 'bash',
      toolInput: 'pnpm test'
    })
    expect(tool?.interactivePrompt).toBeUndefined()
  })

  it('maps OMP ask to blocked and publishes its questions payload', () => {
    const questions = oneQuestion('Choose', [
      { label: 'x', description: 'First' },
      { label: 'y', description: 'Second' }
    ])
    const tool = wired(
      omp,
      hook('tool_execution_start', { tool_name: 'ask', tool_input: questions })
    )
    expect(tool).toMatchObject({ state: 'blocked', agentType: 'omp', toolName: 'ask' })
    expect(tool?.interactivePrompt).toBe(JSON.stringify(questions))
  })

  it('captures Pi session ids on Pi-compatible status events', () => {
    const session = { session_id: 'pi-session-1', session_file: '/tmp/pi-session-1.jsonl' }
    const event = pi.post(hook('before_agent_start', { prompt: 'resume this task', ...session }))

    expect(event?.payload).toMatchObject({
      state: 'working',
      prompt: 'resume this task',
      agentType: 'pi'
    })
    expect(event?.providerSession).toEqual({
      key: 'session_id',
      id: 'pi-session-1',
      transcriptPath: '/tmp/pi-session-1.jsonl'
    })
  })

  it('clears Pi turn cache and emits only resume identity on session_start', () => {
    const start = pi.post(hook('before_agent_start', { prompt: 'stale turn' }))
    expect(start?.payload.prompt).toBe('stale turn')

    const sessionStart = pi.post(
      hook('session_start', {
        session_id: 'pi-session-2',
        session_file: '/tmp/pi-session-2.jsonl'
      })
    )
    expect(sessionStart).toMatchObject({
      providerSessionOnly: true,
      providerSession: {
        key: 'session_id',
        id: 'pi-session-2',
        transcriptPath: '/tmp/pi-session-2.jsonl'
      },
      payload: { state: 'done', prompt: '', agentType: 'pi' }
    })

    expect(pi.post(hook('tool_call', { tool_name: 'bash' }))?.payload.prompt).toBe('')
  })

  it('normalizes Prime status and session identity without Pi-only ask-user behavior', () => {
    const tool = prime.post({
      ...toolCall('ask_user_question', oneQuestion('Choose', ['x'])),
      prompt: 'prime task',
      session_id: 'prime-session-1',
      session_file: '/tmp/prime-session-1.jsonl'
    })
    expect(tool).toMatchObject({
      source: 'prime-agent',
      providerSession: {
        key: 'session_id',
        id: 'prime-session-1',
        transcriptPath: '/tmp/prime-session-1.jsonl'
      },
      payload: { state: 'working', agentType: 'prime-agent', prompt: 'prime task' }
    })
    expect(tool?.payload.interactivePrompt).toBeUndefined()

    const sessionStart = prime.post(
      hook('session_start', {
        session_id: 'prime-session-2',
        session_file: '/tmp/prime-session-2.jsonl'
      })
    )
    expect(sessionStart).toMatchObject({
      providerSessionOnly: true,
      payload: { state: 'done', prompt: '', agentType: 'prime-agent' }
    })
  })
})

/**
 * omp is the inverse of Codex: it emits `tool_approval_requested` only after its own policy engine
 * resolved to "prompt", and then parks on a human Approve/Deny select. Auto-approved calls emit
 * nothing at all, so the event always means a human is blocked.
 *
 * The emitter forwards omp's `approval_mode`, which is the ambient mode (`always-ask` | `write` |
 * `yolo`) rather than the verdict. A per-tool `tools.approval.<tool>: prompt` prompts under every
 * mode, so a genuinely blocked human arrives carrying `yolo`. These pin that no value of that
 * field — recognised or not — can downgrade the wait to working (STA-7698).
 */
describe('OMP approval ownership', () => {
  const approvalRequest = (extra: Record<string, unknown>) =>
    omp.post(hook('tool_approval_requested', { tool_name: 'bash', ...extra }))?.payload
  const resolved = (approved: boolean) =>
    hook('tool_approval_resolved', { tool_name: 'bash', approved })

  // omp 17.0.5's `tools.approvalMode` enum, captured off the wire from a real run of each mode.
  // `yolo` is the omp default and the one value that looks auto-approving, but omp only emits the
  // event when something already forced a prompt, so downgrading on it would hide a live prompt.
  it.each(['always-ask', 'write', 'yolo'])(
    'keeps an approval request blocked under approval_mode %s',
    (approvalMode) => {
      expect(approvalRequest({ approval_mode: approvalMode })).toMatchObject({
        state: 'blocked',
        agentType: 'omp',
        toolName: 'bash'
      })
    }
  )

  it.each([
    ['missing', {}],
    ['unrecognised', { approval_mode: 'some-future-mode' }],
    ['non-string', { approval_mode: 3 }],
    ['null', { approval_mode: null }]
  ])('treats a %s approval_mode exactly like today', (_name, extra) => {
    expect(approvalRequest(extra)?.state).toBe('blocked')
  })

  it('reports the reason omp sends as the tool input preview', () => {
    // omp's bash tool returns this reason for its critical-pattern override.
    expect(
      approvalRequest({ reason: 'Critical pattern detected', approval_mode: 'write' })
    ).toMatchObject({ state: 'blocked', toolInput: 'Critical pattern detected' })
  })

  it('leaves the tool input unset when omp sends no reason', () => {
    expect(approvalRequest({ approval_mode: 'always-ask' })?.toolInput).toBeUndefined()
  })

  it('blocks an OMP pane on a tool approval request and clears it on resolution', () => {
    const requested = approvalRequest({
      reason: 'Critical pattern detected',
      approval_mode: 'always-ask'
    })
    expect(requested).toMatchObject({
      state: 'blocked',
      agentType: 'omp',
      toolName: 'bash',
      toolInput: 'Critical pattern detected'
    })

    const cleared = omp.post(resolved(true))?.payload

    expect(cleared).toMatchObject({ state: 'working', toolName: 'bash' })
    expect(cleared?.toolInput).toBeUndefined()
  })

  it('clears the wait on resolution regardless of the mode that requested it', () => {
    expect(approvalRequest({ approval_mode: 'yolo' })?.state).toBe('blocked')
    expect(omp.post(resolved(true))?.payload).toMatchObject({
      state: 'working',
      toolName: 'bash'
    })
  })

  /** Posts and admits the row, as the hook server does, so the next post sees it. */
  function deliver(payload: Record<string, unknown>): string {
    omp.accept(payload)
    return omp.state.lastStatusByPaneKey.get(PANE_KEY)?.payload.state ?? 'none'
  }
  const onBash = (hookEventName: string) => hook(hookEventName, { tool_name: 'bash' })

  // The order omp 17 posted for a denied bash call, captured off a live run's extension events.
  it('keeps the approval wait through the tool_execution_start omp posts right after it', () => {
    expect(deliver(onBash('tool_call'))).toBe('working')
    expect(deliver({ ...onBash('tool_approval_requested'), approval_mode: 'always-ask' })).toBe(
      'blocked'
    )
    expect(deliver(onBash('tool_execution_start'))).toBe('blocked')
    expect(deliver(resolved(false))).toBe('working')
    expect(deliver(onBash('tool_execution_end'))).toBe('working')
    expect(deliver(hook('agent_end'))).toBe('done')
  })

  it('ends a held approval wait when a new turn starts', () => {
    deliver(onBash('tool_approval_requested'))
    expect(deliver(hook('agent_start'))).toBe('working')
  })

  it('lets an ask wait end on its own tool_execution_end', () => {
    expect(deliver(hook('tool_execution_start', { tool_name: 'ask' }))).toBe('blocked')
    expect(deliver(hook('tool_execution_end', { tool_name: 'ask' }))).toBe('working')
  })

  // Pi and prime-agent share this normalizer but have no approval lifecycle, so the field must not
  // give their panes a status row.
  it.each([
    ['tool_approval_requested', 'always-ask'],
    ['tool_approval_requested', 'write'],
    ['tool_approval_requested', 'yolo'],
    ['tool_approval_requested', undefined],
    ['tool_approval_resolved', undefined]
  ])('still ignores a Pi %s carrying approval_mode %s', (hookEventName, approvalMode) => {
    expect(
      pi.post(hook(hookEventName, { tool_name: 'bash', approval_mode: approvalMode }))
    ).toBeNull()
  })

  it('leaves a Pi input modal waiting, not blocked, when approval_mode is present', () => {
    expect(pi.post(hook('ui_prompt_start', { approval_mode: 'yolo' }))?.payload.state).toBe(
      'waiting'
    )
  })
})
