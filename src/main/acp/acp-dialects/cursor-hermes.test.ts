import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { acpDispatchPrompt } from '../acp-prompt-content'
import { openAcpAdapterRig, PROVIDER_SESSION } from '../acp-structured-adapter.test-support'
import { resolveAcpLaunchInvocation } from '../acp-structured-launch-resolution'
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
  it('launches against its selected login without either ambient Cursor credential', async () => {
    const account = { variable: 'CURSOR_CONFIG_DIR', path: '/selected/cursor' }
    const launch = await resolveAcpLaunchInvocation(CURSOR_LAUNCH_SPEC, account, {
      dataDirectory: '/host-data',
      inheritedEnv: { CURSOR_AUTH_TOKEN: 'inherited' },
      resolveEnvironment: async () => ({ CURSOR_API_KEY: 'login-shell', PATH: '/tools' }),
      resolveLaunchEnv: () => ({ CURSOR_AUTH_TOKEN: 'overlay', CURSOR_CONFIG_DIR: '/ignored' }),
      resolveCommand: () => '/tools/cursor-agent'
    })
    expect(launch.env).toMatchObject({ CURSOR_CONFIG_DIR: account.path, PATH: '/tools' })
    expect(launch.env).not.toHaveProperty('CURSOR_API_KEY')
    expect(launch.env).not.toHaveProperty('CURSOR_AUTH_TOKEN')
    expect(launch.envToDelete).toEqual(['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'])
  })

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
  it('keeps the pinned profile but strips ambient auth and approval overrides from all env sources', async () => {
    const account = { variable: 'HERMES_HOME', path: '/selected/hermes/profiles/work' }
    const inheritedEnv = {
      HERMES_YOLO_MODE: '1',
      HERMES_SINGLE_QUERY_SESSION: '1',
      CUSTOM_PROVIDER_API_KEY: 'parent-only'
    }
    const shell = { NOUS_API_KEY: 'shell', OPENROUTER_API_KEY: 'shell', HF_TOKEN: 'shell' }
    const overlay = {
      OPENAI_API_KEY: 'overlay',
      CLAUDE_CODE_OAUTH_TOKEN: 'overlay',
      HERMES_ACP_AUTO_APPROVE: '1',
      HERMES_ACCEPT_HOOKS: '1'
    }
    const launch = await resolveAcpLaunchInvocation(HERMES_LAUNCH_SPEC, account, {
      dataDirectory: '/host-data',
      inheritedEnv,
      resolveEnvironment: async () => ({ ...shell, PATH: '/tools' }),
      resolveLaunchEnv: () => ({ ...overlay, HERMES_HOME: '/ignored' }),
      resolveCommand: () => '/tools/hermes'
    })
    expect(launch.env).toMatchObject({ HERMES_HOME: account.path, PATH: '/tools' })
    for (const key of Object.keys({ ...inheritedEnv, ...shell, ...overlay })) {
      expect(launch.env).not.toHaveProperty(key)
      expect(launch.envToDelete).toContain(key)
    }
  })

  it('hides approval controls and refuses them at dispatch, including folded case and split text', async () => {
    const spec = HERMES_LAUNCH_SPEC
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptCommands(
      ['yolo', '/APPROVALS', 'approve', 'deny', 'help'].map((name) => ({ name, description: name }))
    )
    expect(options.readCommands()?.map(({ name }) => name)).toEqual(['help'])
    const send = (textBlocks: string[]) =>
      acpDispatchPrompt(
        {
          kind: 'message',
          role: 'user',
          blocks: textBlocks.map((text) => ({ type: 'text', text }))
        },
        { spec, connection: { initialize: async () => ({ protocolVersion: 1 }) } }
      )
    for (const blocks of [
      ['  /YOLO', 'off'],
      [' ', '/approvals off'],
      ['/approve always'],
      ['/deny']
    ]) {
      await expect(send(blocks)).resolves.toMatchObject({
        rejection: { kind: 'commandUnavailable' }
      })
    }
    await expect(send(['Explain what /yolo does.'])).resolves.toEqual([
      { type: 'text', text: 'Explain what /yolo does.' }
    ])
  })

  it('refuses startup if Hermes reports bypass after Ask is requested', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quirky-hermes-approval-'))
    try {
      const configOptions = [
        {
          id: 'edit_policy',
          name: 'Permission',
          category: 'mode',
          type: 'select',
          currentValue: 'session',
          options: ['ask', 'session'].map((value) => ({ value, name: value }))
        }
      ]
      const spec = HERMES_LAUNCH_SPEC
      const rig = await openAcpAdapterRig({
        spec: {
          ...spec,
          account: {
            ...spec.account,
            resolve: async () => ({ variable: 'HERMES_HOME', path: home })
          }
        },
        launch: { version: '0.23.0' },
        script(agent) {
          agent.on('session/new', (frame) =>
            agent.reply(frame, { sessionId: PROVIDER_SESSION, configOptions })
          )
          agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions }))
        }
      })
      try {
        await rig.acquire({ permissionMode: 'ask' })
        expect(rig.sent('session/set_config_option')).toMatchObject([
          { params: { configId: 'edit_policy', value: 'ask' } }
        ])
        expect(rig.openFailure()).toHaveProperty(
          'message',
          'Permission mode could not be confirmed'
        )
        expect(rig.sent('session/prompt')).toEqual([])
      } finally {
        await rig.adapter.closeSession(SESSION)
      }
    } finally {
      await closeProviderTimelineRigs()
      await rm(home, { recursive: true, force: true })
    }
  })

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
