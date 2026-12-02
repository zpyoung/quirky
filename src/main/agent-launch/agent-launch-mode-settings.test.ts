import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RuntimeStore } from '../runtime/runtime-store-contract'
import { decideAgentLaunchMode } from './agent-launch-mode'

vi.mock('electron', () => ({ app: { getPath: () => '/quirky-state', isPackaged: true } }))

describe('host launch preference ownership', () => {
  it.each([false, true])('keeps saved choices private with Agents disabled=%s', (disabled) => {
    const settings: ReturnType<RuntimeStore['getSettings']> = {
      ...getDefaultSettings('/tmp'),
      nativeChatProviders: { claude: false },
      disabledTuiAgents: disabled ? ['claude'] : []
    }
    const store = { getSettings: () => settings }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: construction and these readers use only getSettings from the fixture.
    const runtime = new QuirkyRuntimeService(store as RuntimeStore)
    expect(runtime.getClientSettings()).not.toHaveProperty('nativeChatProviders')
  })
})

describe('launch surface without a chat setting', () => {
  it.each(['claude', 'codex', 'pi', 'grok', 'aider'])(
    'starts %s in a terminal when no surface is asked for',
    (agent) => {
      expect(decideAgentLaunchMode({ placement: { agent } })).toMatchObject({
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default',
        detail: expect.stringContaining('in a terminal.')
      })
    }
  )

  it('starts a chat only when the caller asks for one', () => {
    expect(decideAgentLaunchMode({ placement: { agent: 'grok' }, surface: 'chat' })).toMatchObject({
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested'
    })
  })

  it('keeps an explicit terminal request as requested', () => {
    expect(
      decideAgentLaunchMode({ placement: { agent: 'claude' }, surface: 'terminal' })
    ).toMatchObject({ mode: 'terminal', reason: 'requested' })
  })
})
