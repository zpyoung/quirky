import { afterEach, describe, expect, it } from 'vitest'
import { providerDiagnosticOf } from '../../shared/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../shared/agent-session-execution-options'
import {
  closePiRpcAdapterFixtures,
  restart,
  sessionId,
  setup,
  state,
  type FakeConnection
} from './rpc-session-adapter.test-fixture'

afterEach(closePiRpcAdapterFixtures)

const acceptsEffort: NonNullable<FakeConnection['requestOverride']> = (command) =>
  command === 'set_thinking_level' ? Promise.resolve({}) : undefined

const chooseEffort = {
  text: 'Choose a reasoning effort for this model, then send the message again',
  audience: 'person'
}

type Harness = Awaited<ReturnType<typeof setup>>

function message(
  h: Harness,
  executionOptions: AgentSessionExecutionOptions,
  clientMessageId: string,
  fence = 7
) {
  return h.adapter.dispatch({
    sessionId,
    fence,
    clientMessageId,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: clientMessageId }] },
    executionOptions
  })
}

async function refusal(sending: Promise<unknown>): Promise<unknown> {
  const error = await sending.then(
    () => null,
    (thrown: unknown) => thrown
  )
  expect(error).toMatchObject({ name: 'AgentSessionOptionRejectedError' })
  return providerDiagnosticOf(error)
}

function writes(connection: FakeConnection): string[] {
  return connection.requests.filter((command) => command.startsWith('set_'))
}

describe('the effort a Pi message runs on', () => {
  it('sends a message that names a model and no effort on the one Pi picks', async () => {
    const h = await setup()
    await expect(message(h, { model: 'anthropic/model-2' }, 'first')).resolves.toEqual({
      state: 'admitted'
    })
    await expect(message(h, { model: 'anthropic/model-3' }, 'second')).resolves.toEqual({
      state: 'admitted'
    })
    expect(writes(h.connection)).toEqual(['set_model', 'set_model'])
    expect(h.connection.sent).toMatchObject([{ message: 'first' }, { message: 'second' }])
  })

  it('refuses a message with no effort after an explicit one, saying what to do', async () => {
    const h = await setup()
    h.connection.requestOverride = acceptsEffort
    await message(h, { model: 'anthropic/model-2', effort: 'low' }, 'picked')

    expect(await refusal(message(h, { model: 'anthropic/model-3' }, 'other'))).toEqual(chooseEffort)
    expect(await refusal(message(h, { model: 'anthropic/model-3' }, 'again'))).toEqual(chooseEffort)
    expect(h.connection.sent).toMatchObject([{ message: 'picked' }])
  })

  it('counts an effort write Pi never answered', async () => {
    const h = await setup()
    h.connection.requestOverride = (command) =>
      command === 'set_thinking_level' ? Promise.reject(new Error('timed out')) : undefined
    await refusal(message(h, { model: 'anthropic/model-2', effort: 'low' }, 'lost'))

    expect(await refusal(message(h, { model: 'anthropic/model-3' }, 'next'))).toEqual(chooseEffort)
    expect(h.connection.sent).toEqual([])
  })

  it('counts an effort picked on its own', async () => {
    const h = await setup()
    h.connection.requestOverride = acceptsEffort
    await h.adapter.setOption({ sessionId, fence: 7, key: 'effort', value: 'high' })

    expect(await refusal(message(h, { model: 'anthropic/model-2' }, 'next'))).toEqual(chooseEffort)
  })

  it('sends on a model that takes no effort', async () => {
    const h = await setup()
    h.connection.requestOverride = acceptsEffort
    await message(h, { model: 'anthropic/model-2', effort: 'low' }, 'picked')
    h.connection.requestOverride = (command) =>
      command === 'get_state'
        ? Promise.resolve({
            ...state,
            model: { provider: 'anthropic', id: 'plain', reasoning: false }
          })
        : undefined

    await expect(message(h, { model: 'anthropic/plain' }, 'next')).resolves.toEqual({
      state: 'admitted'
    })
  })

  it('goes back to the opening effort with the opening model, which frees the next switch', async () => {
    const h = await setup()
    const configure = (connection: FakeConnection): void => {
      connection.requestOverride = (command) =>
        command === 'get_state'
          ? Promise.resolve({ ...state, thinkingLevel: 'medium' })
          : acceptsEffort(command)
    }
    const { acquired, child } = await restart(h, configure)
    await h.adapter.open({
      sessionId,
      fence: 8,
      acquisitionGeneration: acquired.acquisitionGeneration,
      signal: new AbortController().signal
    })
    await message(h, { model: 'anthropic/model-2', effort: 'low' }, 'picked', 8)

    await expect(message(h, { model: 'anthropic/model-1' }, 'back', 8)).resolves.toEqual({
      state: 'admitted'
    })
    expect(child.requestParams.at(-1)).toEqual({ level: 'medium' })
    await expect(message(h, { model: 'anthropic/model-2' }, 'on', 8)).resolves.toEqual({
      state: 'admitted'
    })
    expect(writes(child)).toEqual([
      'set_model',
      'set_thinking_level',
      'set_model',
      'set_thinking_level',
      'set_model'
    ])
  })
})
