import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { createAgentQuestionAnsweredInference } from './agent-question-answered-inference'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const SINGLE_SELECT_PROMPT = JSON.stringify({
  questions: [
    {
      question: 'pick a color',
      multiSelect: false,
      options: [{ label: 'red' }, { label: 'blue' }]
    }
  ]
})

function makeWaitingQuestionEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'waiting',
    prompt: 'pick a color',
    updatedAt: 1_000,
    stateStartedAt: 900,
    agentType: 'claude',
    paneKey: PANE_KEY,
    stateHistory: [],
    toolName: 'AskUserQuestion',
    interactivePrompt: SINGLE_SELECT_PROMPT,
    ...overrides
  }
}

function makeInference(entry: AgentStatusEntry | undefined) {
  const inferQuestionAnswered = vi.fn()
  const inference = createAgentQuestionAnsweredInference({
    paneKey: PANE_KEY,
    getStatusEntry: () => entry,
    inferQuestionAnswered,
    now: () => 2_000
  })
  return { inference, inferQuestionAnswered }
}

describe('agent question-answered inference', () => {
  it('reports the baseline when Enter is sent to a waiting question pane', () => {
    const { inference, inferQuestionAnswered } = makeInference(makeWaitingQuestionEntry())

    inference.observeSentTerminalInput('\r')

    expect(inferQuestionAnswered).toHaveBeenCalledExactlyOnceWith({
      paneKey: PANE_KEY,
      baselineUpdatedAt: 1_000,
      baselineStateStartedAt: 900,
      baselinePrompt: 'pick a color',
      baselineAgentType: 'claude'
    })
  })

  it.each([
    { title: 'accepts kitty-keyboard Enter encodings', data: '\x1b[13u', overrides: {} },
    {
      title: 'accepts a bare digit quick-select, which submits without Enter',
      data: '2',
      overrides: {}
    },
    {
      title: 'keeps the legacy Enter fallback when the hook omitted tool input',
      data: '\r',
      overrides: { interactivePrompt: undefined }
    }
  ])('$title', ({ data, overrides }) => {
    const { inference, inferQuestionAnswered } = makeInference(makeWaitingQuestionEntry(overrides))

    inference.observeSentTerminalInput(data)

    expect(inferQuestionAnswered).toHaveBeenCalledOnce()
  })

  const multiQuestion = JSON.stringify({
    questions: [
      { question: 'first?', multiSelect: false, options: [{ label: 'A' }] },
      { question: 'second?', multiSelect: false, options: [{ label: 'B' }] }
    ]
  })
  const multiSelect = JSON.stringify({
    questions: [
      { question: 'pick several', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }
    ]
  })

  it.each([
    {
      title: 'keeps waiting when a digit only advances a multi-question answer',
      overrides: { interactivePrompt: multiQuestion },
      inputs: ['1', '\r']
    },
    {
      title: 'keeps waiting when a digit only toggles a multi-select answer',
      overrides: { interactivePrompt: multiSelect },
      inputs: ['1', '\r']
    },
    // Two declared options means 3 opens Claude's synthetic "Type something" row.
    {
      title: 'keeps waiting when the synthetic free-text row is selected',
      overrides: {},
      inputs: ['3']
    },
    {
      title: 'keeps waiting when capped or malformed prompt JSON hides the question shape',
      overrides: { interactivePrompt: '{"questions":[' },
      inputs: ['\r']
    },
    {
      title: 'ignores non-submit input, batched keystrokes, and pastes',
      overrides: {},
      inputs: ['\x1b', 'a', '0', '12', 'yes\r', '\x1b[200~line one\nline two\x1b[201~']
    }
  ])('$title', ({ overrides, inputs }) => {
    const { inference, inferQuestionAnswered } = makeInference(makeWaitingQuestionEntry(overrides))

    for (const data of inputs) {
      inference.observeSentTerminalInput(data)
    }

    expect(inferQuestionAnswered).not.toHaveBeenCalled()
  })

  it('does not read status for ordinary terminal input', () => {
    const getStatusEntry = vi.fn(() => makeWaitingQuestionEntry())
    const inferQuestionAnswered = vi.fn()
    const inference = createAgentQuestionAnsweredInference({
      paneKey: PANE_KEY,
      getStatusEntry,
      inferQuestionAnswered
    })

    inference.observeSentTerminalInput('ordinary typing')

    expect(getStatusEntry).not.toHaveBeenCalled()
    expect(inferQuestionAnswered).not.toHaveBeenCalled()
  })

  it('ignores panes without a fresh waiting AskUserQuestion status', () => {
    const cases: (AgentStatusEntry | undefined)[] = [
      undefined,
      makeWaitingQuestionEntry({ state: 'working' }),
      makeWaitingQuestionEntry({ toolName: 'Bash' }),
      makeWaitingQuestionEntry({ agentType: 'codex' }),
      // Why: a stale wait past the freshness horizon no longer renders amber,
      // so a keystroke must not synthesize activity for it.
      makeWaitingQuestionEntry({ updatedAt: -100_000_000, stateStartedAt: -100_000_000 })
    ]
    for (const entry of cases) {
      const { inference, inferQuestionAnswered } = makeInference(entry)
      inference.observeSentTerminalInput('\r')
      expect(inferQuestionAnswered).not.toHaveBeenCalled()
    }
  })
})

describe('Codex async question skip', () => {
  const NOW = 1_000

  function observe(overrides: Partial<AgentStatusEntry>, data: string): boolean {
    const inferQuestionAnswered = vi.fn()
    createAgentQuestionAnsweredInference({
      paneKey: PANE_KEY,
      getStatusEntry: () =>
        makeWaitingQuestionEntry({
          agentType: 'codex',
          toolName: 'request_user_input_async',
          ...overrides
        }),
      inferQuestionAnswered,
      now: () => NOW
    }).observeSentTerminalInput(data)
    return inferQuestionAnswered.mock.calls.length > 0
  }

  it.each(['\x1d', '\x1b[93;5u'])('infers a skip from Ctrl+] (%j)', (data) => {
    expect(observe({}, data)).toBe(true)
  })

  it('ignores Enter, which Codex reports through a reply hook', () => {
    expect(observe({}, '\r')).toBe(false)
  })

  it('ignores Ctrl+] for other rows', () => {
    expect(observe({ agentType: 'claude', toolName: 'AskUserQuestion' }, '\x1d')).toBe(false)
    expect(observe({ state: 'working' }, '\x1d')).toBe(false)
  })
})
