import { describe, expect, it } from 'vitest'
import { AgentLaunch } from '../../../../shared/rpc-contract/agent-launch-params'
import { STRUCTURED_AGENT_IDS } from '../../structured-agent-ids'
import { resolveChatLaunchEngine } from './agent-launch-chat-engine'
import { STRUCTURED_AGENT_RUNTIME_REGISTRATIONS } from '../../structured-agent-runtime-registrations'

const TARGET = { kind: 'existing', worktree: 'id:wt-1' }

function host(settings: Record<string, unknown>) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: engine resolution reaches only the store's getSettings reader.
    requireStore: () => ({ getSettings: () => settings }) as never
  }
}

function wire(params: Record<string, unknown>) {
  return AgentLaunch.parse({ target: TARGET, ...params })
}

describe('resolving the engine of a chat launch on the host', () => {
  it('returns a launch that names an agent unchanged, without reading settings', () => {
    const refuses = {
      requireStore: () => {
        throw new Error('settings must not be read')
      }
    }
    expect(resolveChatLaunchEngine(wire({ agent: 'claude' }), refuses)).toMatchObject({
      agent: 'claude'
    })
    expect(
      resolveChatLaunchEngine(wire({ agent: 'chat', engine: 'codex' }), refuses)
    ).toMatchObject({ agent: 'codex', surface: 'chat' })
  })

  it('starts an engine-less chat on New chats start on', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat' }),
      host({ newChatEngine: { agent: 'codex' } })
    )
    expect(resolved).toMatchObject({ agent: 'codex', surface: 'chat' })
  })

  it('seeds an engine-less chat with the model saved beside New chats start on', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat' }),
      host({ newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } })
    )
    expect(resolved).toMatchObject({
      agent: 'codex',
      surface: 'chat',
      sessionOptions: { model: 'gpt-5.6-sol' }
    })
  })

  it('keeps the other launch options when it seeds the model', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat', sessionOptions: { effort: 'high' } }),
      host({ newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } })
    )
    expect(resolved.sessionOptions).toEqual({ effort: 'high', model: 'gpt-5.6-sol' })
  })

  it('lets a model the launch names win over the saved one', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat', sessionOptions: { model: 'gpt-5.5' } }),
      host({ newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } })
    )
    expect(resolved).toMatchObject({ agent: 'codex', sessionOptions: { model: 'gpt-5.5' } })
  })

  it('seeds no model when New chats start on has none saved', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat' }),
      host({ newChatEngine: { agent: 'codex' } })
    )
    expect(resolved.sessionOptions).toBeUndefined()
  })

  it('seeds no model into a chat whose engine the launch names', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat', engine: 'codex' }),
      host({ newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } })
    )
    expect(resolved.sessionOptions).toBeUndefined()
  })

  it('seeds no model when the saved engine cannot run and another one starts the chat', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat' }),
      host({ newChatEngine: { agent: 'grok-unknown', model: 'x' } })
    )
    expect(resolved.sessionOptions).toBeUndefined()
  })

  it('starts an engine-less chat on the first engine the user left on when none is chosen', () => {
    const resolved = resolveChatLaunchEngine(
      wire({ agent: 'chat' }),
      host({ nativeChatProviders: { pi: false, codex: false } })
    )
    expect(resolved).toMatchObject({ agent: 'claude', surface: 'chat' })
  })

  it('falls back to the registered engines when the settings cannot be read', () => {
    const resolved = resolveChatLaunchEngine(wire({ agent: 'chat' }), {
      requireStore: () => {
        throw new Error('store unavailable')
      }
    })
    expect(resolved).toMatchObject({ surface: 'chat' })
  })

  it('refuses an engine-less chat when every engine is switched off', () => {
    const everyEngineOff = Object.fromEntries(STRUCTURED_AGENT_IDS.map((engine) => [engine, false]))
    expect(() =>
      resolveChatLaunchEngine(
        wire({ agent: 'chat' }),
        host({ nativeChatProviders: everyEngineOff })
      )
    ).toThrow('No chat engine is available on this host.')
  })

  it('checks a reserved session id against the engine the host picked', () => {
    expect(() =>
      resolveChatLaunchEngine(
        wire({ agent: 'chat', sessionId: 'codex_9b1deb4d_3b7d_4bad_9bdd_2b0d7b3dcb6d' }),
        host({ newChatEngine: { agent: 'claude' } })
      )
    ).toThrow('Launch session id must be named for its agent')
  })
})
