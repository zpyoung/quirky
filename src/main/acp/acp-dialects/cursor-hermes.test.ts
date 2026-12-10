import { describe, expect, it } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { applyAcpMessageOptions } from '../acp-message-execution-options'
import { AcpStructuredOptions } from '../acp-structured-options'
import { AcpTimelineTranslator } from '../acp-timeline-translator'
import { readCursorModelCatalog } from './cursor-model-catalog'

const cursorModel = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'default',
  options: [
    { value: 'default', name: 'Auto' },
    { value: 'gpt-5.3-codex', name: 'GPT 5.3' }
  ]
} as const

const fast = { id: 'fast', name: 'Fast', type: 'boolean', currentValue: false } as const

describe('Cursor ACP', () => {
  it('normalizes a saved CLI variant and keeps explicit Fast off', async () => {
    const options = new AcpStructuredOptions(CURSOR_LAUNCH_SPEC.dialect)
    options.adoptSession({ configOptions: [{ ...cursorModel, options: [...cursorModel.options] }] })
    const writes: [string, string][] = []
    await applyAcpMessageOptions(
      { sessionId: 'chat', options, spec: CURSOR_LAUNCH_SPEC },
      { model: 'gpt-5.3-codex-xhigh-fast', fastMode: 'false' },
      async (key, value) => {
        writes.push([key, value])
        if (key === 'model') {
          options.adoptConfigOptions([
            { ...cursorModel, currentValue: value, options: [...cursorModel.options] },
            fast
          ])
        }
      },
      () => true
    )
    expect(writes).toEqual([
      ['model', 'gpt-5.3-codex'],
      ['effort', 'extra-high'],
      ['fastMode', 'false']
    ])
    expect(options.write('fastMode', 'true')).toEqual({
      method: 'config',
      configId: 'fast',
      value: true
    })
  })

  it('reads each model’s effort and Fast without treating its own defaults as configured', async () => {
    const result = await readCursorModelCatalog({
      requestSessionFreeExtension: async () => ({
        models: [{ value: 'gpt', name: 'GPT', configOptions: [fast] }]
      })
    })
    expect(result).toEqual([
      {
        id: 'gpt',
        label: 'GPT',
        isDefault: false,
        efforts: [],
        supportsFastMode: true,
        defaultFastMode: false
      }
    ])
  })

  it('allows Cursor questions without a session id but refuses a different session', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 's',
      dialect: CURSOR_LAUNCH_SPEC.dialect
    })
    const params = {
      questions: [{ id: 'where', prompt: 'Where?', options: [{ id: 'here', label: 'Here' }] }]
    }
    const request = translator.request('cursor/ask_question', params, 1)
    expect(request.presentation?.reply({ kind: 'option', optionId: 'here' })).toEqual({
      outcome: {
        outcome: 'answered',
        answers: [{ questionId: 'where', selectedOptionIds: ['here'] }]
      }
    })
    expect(() =>
      translator.request('cursor/ask_question', { ...params, sessionId: 'other' }, 2)
    ).toThrow('unknown session')
    expect(CURSOR_LAUNCH_SPEC.args({ fullAccess: true })).toEqual(['--disable-auto-update', 'acp'])
  })
})

describe('Hermes ACP', () => {
  it('normalizes command previews and terminal results without mistaking command output for an exit code', () => {
    const dialect = HERMES_LAUNCH_SPEC.dialect
    const call = {
      toolCallId: 'terminal-1',
      kind: 'execute',
      status: 'in_progress',
      title: 'terminal: pwd'
    } as const
    expect(dialect.toolName?.(call)).toBe('terminal')
    expect(
      dialect.normalizeToolUpdate?.({
        ...call,
        content: [{ type: 'content', content: { type: 'text', text: '$ pwd' } }]
      })
    ).toMatchObject({ rawInput: { command: 'pwd' }, content: [] })
    const result = (text: string) => ({
      ...call,
      status: 'completed' as const,
      content: [{ type: 'content' as const, content: { type: 'text' as const, text } }]
    })
    expect(
      dialect.normalizeToolUpdate?.(
        result('terminal result\n- **output:** /repo\n- **exit_code:** 0')
      )
    ).toMatchObject({ rawOutput: { stdout: '/repo', exitCode: 0 } })
    const ambiguous = result(
      'terminal result\n- **output:** hi\n- **exit_code:** 7\n- **exit_code:** 0'
    )
    expect(dialect.normalizeToolUpdate?.(ambiguous)).toEqual(ambiguous)
    expect(HERMES_LAUNCH_SPEC.args({ fullAccess: true })).toEqual(['acp'])
  })

  it('reports complete diagnostics without exposing the truncated first line or API keys', () => {
    const redact = HERMES_LAUNCH_SPEC.dialect.stderrDiagnostic
    const diagnostic = '\nAPI_KEY=secret-test-value\nThe gateway exited.'
    const tail = 'key-fragment'.repeat(900).slice(0, 8192 - diagnostic.length) + diagnostic
    const result = redact?.(tail)
    expect(result).toContain('The gateway exited.')
    expect(result).not.toMatch(/key-fragment|secret-test-value/)
  })
})
