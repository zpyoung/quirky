import { describe, expect, it, vi } from 'vitest'
import {
  acquired,
  adapterFor,
  claudeFrame,
  fakeClaude,
  identityFor,
  recordingJournalSink,
  USER_MESSAGE
} from './claude-structured-session-test-support'
import { captureStructuredExecutionOptions } from '../native-chat/agent-session-wire/structured-agent-session-execution-options'
import { claudeAndCodexAgents } from '../native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-state'

const MODELS = [
  { value: 'default', resolvedModel: 'claude-sonnet-5' },
  {
    value: 'sonnet',
    resolvedModel: 'claude-sonnet-5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'high']
  },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'high']
  }
]

describe('Claude accepted message choices', () => {
  it.each([false, true])(
    'delivers resumed choices despite optional reports (alias listed: %s)',
    async (listed) => {
      const saved = { model: 'opus[1m]', effort: 'high', fastMode: 'false' } as const
      const models = listed ? [...MODELS, { value: saved.model }] : MODELS
      const claude = fakeClaude({ initModels: models, routes: { list_models: () => models } })
      const adapter = adapterFor(claude, { resumesTranscript: true })
      await adapter.acquire({
        identity: identityFor(),
        fence: 7,
        spawnToken: 'resume',
        options: saved,
        events: recordingJournalSink()
      })
      const connection = claude.connections[0]!
      claudeFrame(connection, { type: 'system', subtype: 'init', model: 'claude-opus-5' })
      connection.calls.length = 0
      for (const clientMessageId of ['restart', 'followup']) {
        await expect(
          adapter.dispatch({
            sessionId: 'session-1',
            clientMessageId,
            body: USER_MESSAGE,
            executionOptions: saved,
            fence: 7
          })
        ).resolves.toMatchObject({ state: 'admitted' })
        await adapter.readOptions({ sessionId: 'session-1', fence: 7 })
      }
      expect(
        connection.calls.filter((call) =>
          ['set_model', 'apply_flag_settings'].includes(call.subtype)
        )
      ).toEqual([])
      for (const clientMessageId of ['changed', 'unchanged']) {
        await expect(
          adapter.dispatch({
            sessionId: 'session-1',
            clientMessageId,
            body: USER_MESSAGE,
            executionOptions: { ...saved, model: 'custom[1m]', effort: 'low' },
            fence: 7
          })
        ).resolves.toMatchObject({ state: 'admitted' })
      }
      expect(
        connection.calls.filter((call) =>
          ['set_model', 'apply_flag_settings'].includes(call.subtype)
        )
      ).toEqual([
        { subtype: 'set_model', params: { model: 'custom[1m]' } },
        { subtype: 'apply_flag_settings', params: { settings: { effortLevel: 'low' } } }
      ])
      const failure = new Error('control refused')
      connection.setModel = async () => {
        throw failure
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await expect(
          adapter.dispatch({
            sessionId: 'session-1',
            clientMessageId: `refused-${listed}`,
            body: USER_MESSAGE,
            executionOptions: { model: 'another' },
            fence: 7
          })
        ).resolves.toMatchObject({ state: 'rejected' })
        expect(connection.sent).toHaveLength(4)
        expect(warn).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ error: failure })
        )
      } finally {
        warn.mockRestore()
      }
    }
  )

  it.each([
    ['the effort the CLI applied over the settings level', 'low', { effort: 'low' }],
    ['no effort where the CLI applies none, whatever the settings say', null, {}]
  ])('reports %s', async (_name, applied, ranOptions) => {
    let effortLevel = 'high'
    const claude = fakeClaude({
      routes: {
        list_models: () => MODELS,
        apply_flag_settings: ({ settings } = {}) => {
          effortLevel = JSON.stringify(settings).includes('low') ? 'low' : effortLevel
        }
      },
      settings: {
        applied: { model: 'claude-sonnet-5', effort: applied },
        get effective() {
          return { effortLevel }
        }
      }
    })
    const events: ClaudeStructuredSessionEvent[] = []
    const adapter = await acquired(claude, {}, events)
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'options-reported' }))
    )
    const outcome = await adapter.dispatch({
      sessionId: 'session-1',
      clientMessageId: 'm',
      body: USER_MESSAGE,
      executionOptions: {},
      fence: 7
    })
    expect(outcome).toEqual({
      state: 'admitted',
      ranOptions: applied ? { model: 'claude-sonnet-5', ...ranOptions } : {}
    })
  })

  it('applies a held message A before its prompt, then message B on the existing child', async () => {
    const order: string[] = []
    let currentEffort = 'high'
    const claude = fakeClaude({
      routes: {
        list_models: () => MODELS,
        set_model: ({ model } = {}) => order.push(`model:${String(model)}`),
        apply_flag_settings: ({ settings } = {}) => {
          order.push(`effort:${JSON.stringify(settings)}`)
          if (
            typeof settings === 'object' &&
            settings !== null &&
            'effortLevel' in settings &&
            typeof settings.effortLevel === 'string'
          ) {
            currentEffort = settings.effortLevel
          }
        }
      }
    })
    const adapter = await acquired(claude)
    const connection = claude.connections[0]!
    connection.getSettings = async () => ({ effective: { effortLevel: currentEffort } })
    const send = connection.send
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredSend = new Promise<void>((resolve) => {
      entered = resolve
    })
    let first = true
    connection.send = async (message, beforeDispatch) => {
      if (first) {
        first = false
        entered()
        await held
      }
      const result = await send(message, beforeDispatch)
      order.push('prompt')
      return result
    }

    const a = adapter.dispatch({
      sessionId: 'session-1',
      clientMessageId: 'A',
      body: USER_MESSAGE,
      executionOptions: { model: 'sonnet', effort: 'low' },
      fence: 7
    })
    await enteredSend
    await adapter.setOption({ sessionId: 'session-1', key: 'model', value: 'opus', fence: 7 })
    await adapter.setOption({ sessionId: 'session-1', key: 'effort', value: 'high', fence: 7 })
    order.length = 0
    release()
    await expect(a).resolves.toMatchObject({ state: 'admitted' })
    expect(order).toEqual(['model:sonnet', 'effort:{"effortLevel":"low"}', 'prompt'])

    order.length = 0
    await expect(
      adapter.dispatch({
        sessionId: 'session-1',
        clientMessageId: 'B',
        body: USER_MESSAGE,
        executionOptions: { model: 'opus', effort: 'high' },
        fence: 7
      })
    ).resolves.toMatchObject({ state: 'admitted' })
    expect(order).toEqual(['model:opus', 'effort:{"effortLevel":"high"}', 'prompt'])
  })

  it('restores A after an applied unanswered B and an uncorrelated old init', async () => {
    let actual: string | undefined = 'sonnet'
    const claude = fakeClaude({ initModels: MODELS, routes: { list_models: () => MODELS } })
    const adapter = await acquired(claude)
    const connection = claude.connections[0]!
    connection.setModel = async (model) => {
      actual = model
      if (model === 'opus') {
        throw new Error('answer lost')
      }
    }
    await adapter.setOption({ sessionId: 'session-1', key: 'model', value: 'sonnet', fence: 7 })
    await expect(
      adapter.setOption({ sessionId: 'session-1', key: 'model', value: 'opus', fence: 7 })
    ).rejects.toThrow('answer lost')
    claudeFrame(connection, { type: 'system', subtype: 'init', model: 'sonnet' })
    await expect(
      adapter.dispatch({
        sessionId: 'session-1',
        clientMessageId: 'restore',
        body: USER_MESSAGE,
        executionOptions: { model: 'sonnet' },
        fence: 7
      })
    ).resolves.toMatchObject({ state: 'admitted' })
    expect(actual).toBe('sonnet')
    expect(connection.sent).toHaveLength(1)
  })

  it('captures Plan for an older client and restores Claude’s original permission mode for Build', async () => {
    const claude = fakeClaude({ initModels: MODELS, routes: { list_models: () => MODELS } })
    const adapter = await acquired(claude, { options: { permissionMode: 'acceptEdits' } })
    const connection = claude.connections[0]!
    const saved = { interactionMode: 'plan' }
    const ctx = { agents: claudeAndCodexAgents(), agent: 'claude', persistedOptions: saved }
    const plan = captureStructuredExecutionOptions(ctx, { model: 'sonnet' })
    saved.interactionMode = 'default'
    const build = captureStructuredExecutionOptions(ctx)
    if ('refusal' in plan || 'refusal' in build) {
      throw new Error('Claude rejected a valid interaction mode')
    }
    const modeWrites: [mode: string, promptsAlreadySent: number][] = []
    connection.setPermissionMode = async (mode) => {
      modeWrites.push([mode, connection.sent.length])
    }
    for (const [clientMessageId, executionOptions] of [
      ['plan', plan.options],
      ['build', build.options]
    ] as const) {
      await expect(
        adapter.dispatch({
          sessionId: 'session-1',
          clientMessageId,
          body: USER_MESSAGE,
          executionOptions,
          fence: 7
        })
      ).resolves.toMatchObject({ state: 'admitted' })
    }
    expect(connection.sent).toHaveLength(2)
    expect(modeWrites).toEqual([
      ['plan', 0],
      ['acceptEdits', 1]
    ])
  })

  it('keeps saved Fast for an older partial send, freezes it, and honors explicit false', async () => {
    let fastMode = true
    const supported = MODELS.map((model) => ({ ...model, supportsFastMode: true }))
    const claude = fakeClaude({
      initModels: supported,
      routes: {
        list_models: () => supported,
        apply_flag_settings: ({ settings } = {}) => {
          if (
            typeof settings === 'object' &&
            settings !== null &&
            'fastMode' in settings &&
            typeof settings.fastMode === 'boolean'
          ) {
            fastMode = settings.fastMode
          }
        }
      }
    })
    const adapter = await acquired(claude)
    const saved = { model: 'sonnet', effort: 'high', fastMode: 'true' }
    const ctx = { agents: claudeAndCodexAgents(), agent: 'claude', persistedOptions: saved }
    const captured = captureStructuredExecutionOptions(ctx, { model: 'sonnet', effort: 'high' })
    if ('refusal' in captured) {
      throw new Error(captured.refusal.message)
    }
    saved.fastMode = 'false'
    const connection = claude.connections[0]!
    connection.getSettings = async () => ({ effective: { effortLevel: 'high', fastMode } })
    for (const [id, options] of [
      ['old', captured.options],
      ['off', { ...captured.options, fastMode: 'false' }]
    ] as const) {
      await expect(
        adapter.dispatch({
          sessionId: 'session-1',
          clientMessageId: id,
          body: USER_MESSAGE,
          executionOptions: options,
          fence: 7
        })
      ).resolves.toMatchObject({ state: 'admitted' })
    }
    expect(captured.options.fastMode).toBe('true')
    expect(connection.calls.filter((call) => call.subtype === 'apply_flag_settings')).toEqual(
      expect.arrayContaining([
        { subtype: 'apply_flag_settings', params: { settings: { fastMode: true } } },
        { subtype: 'apply_flag_settings', params: { settings: { fastMode: false } } }
      ])
    )
    expect(connection.sent).toHaveLength(2)
  })

  it('restores the configured model and effort for an empty snapshot', async () => {
    let currentEffort = 'high'
    const claude = fakeClaude({
      routes: {
        list_models: () => MODELS,
        apply_flag_settings: ({ settings } = {}) => {
          if (
            typeof settings === 'object' &&
            settings !== null &&
            'effortLevel' in settings &&
            typeof settings.effortLevel === 'string'
          ) {
            currentEffort = settings.effortLevel
          }
        }
      }
    })
    const events: ClaudeStructuredSessionEvent[] = []
    const adapter = await acquired(claude, {}, events)
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'options-reported' }))
    )
    claude.connections[0]!.getSettings = async () => ({ effective: { effortLevel: currentEffort } })
    await adapter.dispatch({
      sessionId: 'session-1',
      clientMessageId: 'A',
      body: USER_MESSAGE,
      executionOptions: { model: 'opus', effort: 'low' },
      fence: 7
    })
    const connection = claude.connections[0]!
    claudeFrame(connection, { type: 'system', subtype: 'init', model: 'claude-opus-5' })
    connection.calls.length = 0
    await expect(
      adapter.dispatch({
        sessionId: 'session-1',
        clientMessageId: 'default',
        body: USER_MESSAGE,
        executionOptions: {},
        fence: 7
      })
    ).resolves.toMatchObject({ state: 'admitted' })
    expect(
      connection.calls.filter((call) => ['set_model', 'apply_flag_settings'].includes(call.subtype))
    ).toEqual([
      { subtype: 'set_model', params: { model: 'claude-sonnet-5' } },
      { subtype: 'apply_flag_settings', params: { settings: { effortLevel: 'high' } } }
    ])
    expect(connection.sent).toHaveLength(2)
  })

  describe('an effort the message’s model does not offer', () => {
    const models = [
      ...MODELS,
      {
        value: 'fable',
        resolvedModel: 'claude-fable-5',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high', 'xhigh']
      },
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5' }
    ]

    async function startedOn(
      options: Record<string, string>,
      applied: { model: string; effort: string | null },
      settingsEffort: string | null = 'high'
    ) {
      const claude = fakeClaude({
        initModel: applied.model,
        initModels: models,
        routes: { list_models: () => models },
        settings: { applied, effective: { effortLevel: settingsEffort } }
      })
      const events: ClaudeStructuredSessionEvent[] = []
      const adapter = adapterFor(claude, {}, events)
      await adapter.acquire({
        identity: identityFor(),
        fence: 7,
        spawnToken: 'spawn-9',
        options,
        events: recordingJournalSink()
      })
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ type: 'options-reported' }))
      )
      const connection = claude.connections[0]!
      return {
        connection,
        send: (clientMessageId: string, executionOptions: Record<string, string>) =>
          adapter.dispatch({
            sessionId: 'session-1',
            clientMessageId,
            body: USER_MESSAGE,
            executionOptions,
            fence: 7
          }),
        writes: () =>
          connection.calls.filter((call) =>
            ['set_model', 'apply_flag_settings'].includes(call.subtype)
          )
      }
    }

    it.each([
      ['a model with no effort control', 'opus', 'high', 'haiku', 'claude-haiku-4-5'],
      ['a model without that level', 'fable', 'xhigh', 'sonnet', 'claude-sonnet-5']
    ])('leaves a launched effort behind on %s', async (_name, launched, effort, next, ran) => {
      const chat = await startedOn({ model: launched, effort }, { model: launched, effort })
      for (const id of ['switched', 'followup']) {
        await expect(chat.send(id, { model: next })).resolves.toMatchObject({ state: 'admitted' })
        claudeFrame(chat.connection, { type: 'system', subtype: 'init', model: ran })
      }
      expect(chat.writes()).toEqual([{ subtype: 'set_model', params: { model: next } }])
      expect(chat.connection.sent).toHaveLength(2)
    })

    // The apps keep showing the effort a model pick dropped, and send it with the new model.
    it.each([
      ['launched with', { effort: 'xhigh' }, 'high'],
      ['takes from its settings', {}, 'xhigh'],
      ['takes from its environment', {}, null]
    ])(
      'admits a message carrying the effort the child %s to a model without that level',
      async (_name, launched, settingsEffort) => {
        const chat = await startedOn(
          { model: 'fable', ...launched },
          { model: 'claude-fable-5', effort: 'xhigh' },
          settingsEffort
        )
        for (const id of ['switched', 'followup']) {
          await expect(chat.send(id, { model: 'sonnet', effort: 'xhigh' })).resolves.toMatchObject({
            state: 'admitted'
          })
          claudeFrame(chat.connection, {
            type: 'system',
            subtype: 'init',
            model: 'claude-sonnet-5'
          })
        }
        expect(chat.writes()).toEqual([{ subtype: 'set_model', params: { model: 'sonnet' } }])
        expect(chat.connection.sent).toHaveLength(2)
      }
    )

    it('does not restore the configured effort on a model with no effort control', async () => {
      const chat = await startedOn({}, { model: 'claude-opus-5', effort: 'high' })
      await expect(chat.send('low', { model: 'opus', effort: 'low' })).resolves.toMatchObject({
        state: 'admitted'
      })
      chat.connection.calls.length = 0
      await expect(chat.send('switched', { model: 'haiku' })).resolves.toMatchObject({
        state: 'admitted'
      })
      expect(chat.writes()).toEqual([{ subtype: 'set_model', params: { model: 'haiku' } }])
    })

    it('ignores a settings effort a client carries to a model with no effort control', async () => {
      const chat = await startedOn({ model: 'haiku' }, { model: 'claude-haiku-4-5', effort: null })
      await expect(chat.send('carried', { model: 'haiku', effort: 'high' })).resolves.toMatchObject(
        { state: 'admitted' }
      )
      expect(chat.writes()).toEqual([])
    })

    it('still refuses a level neither the child holds nor the message’s model offers', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const chat = await startedOn(
          { model: 'opus', effort: 'high' },
          { model: 'claude-opus-5', effort: 'high' }
        )
        await expect(
          chat.send('named', { model: 'sonnet', effort: 'xhigh' })
        ).resolves.toMatchObject({ state: 'rejected' })
        expect(chat.connection.sent).toEqual([])
        expect(warn).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            error: expect.objectContaining({
              message: 'claude model sonnet does not accept effort xhigh'
            })
          })
        )
      } finally {
        warn.mockRestore()
      }
    })
  })
})
