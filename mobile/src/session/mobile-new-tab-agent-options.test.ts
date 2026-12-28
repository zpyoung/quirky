import { describe, expect, it } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { newChatStartHint } from './mobile-new-chat-launch'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

import {
  buildMobileNewTabAgentOptions,
  buildMobileNewTabChatOption,
  buildMobileNewTabOptions,
  buildMobileNewTabPiBoltOption,
  openChatEngines,
  orderMobileNewTabAgents
} from './mobile-new-tab-agent-options'

describe('mobile new-tab agent options', () => {
  it('orders the enabled detected default first', () => {
    expect(orderMobileNewTabAgents('codex', ['gemini', 'codex', 'claude'], ['gemini'])).toEqual([
      'codex',
      'claude'
    ])
  })

  it('returns labeled options for enabled detected agents only', () => {
    expect(
      buildMobileNewTabAgentOptions({ defaultTuiAgent: null, disabledTuiAgents: ['claude'] }, [
        'claude',
        'codex',
        'not-real'
      ])
    ).toEqual([{ agent: 'codex', label: 'Codex' }])
  })

  it('does not show stale presets while detection is pending', () => {
    expect(buildMobileNewTabAgentOptions({ defaultTuiAgent: 'codex' }, null)).toEqual([])
  })
})

describe('mobile new-tab Chat option', () => {
  it('puts Chat before the agents, which keep their own rows', () => {
    expect(buildMobileNewTabOptions({}, ['claude', 'codex']).map((option) => option.kind)).toEqual([
      'chat',
      'agent',
      'agent'
    ])
  })

  it('shows nothing while detection is pending', () => {
    expect(buildMobileNewTabOptions({ newChatEngine: { agent: 'codex' } }, null)).toEqual([])
  })

  it('starts on the engine and model the owner chose for new chats', () => {
    expect(
      buildMobileNewTabChatOption(
        { defaultTuiAgent: 'claude', newChatEngine: { agent: 'codex', model: 'gpt-5' } },
        ['claude', 'codex']
      )
    ).toMatchObject({ engine: 'codex', model: 'gpt-5', engines: ['codex', 'claude'] })
  })

  it('falls back to the first detected engine when the chosen one is not installed', () => {
    expect(
      buildMobileNewTabChatOption({ newChatEngine: { agent: 'codex' } }, ['claude'])
    ).toMatchObject({ engine: 'claude' })
  })

  it('leaves out an engine the owner switched off for chat', () => {
    expect(
      buildMobileNewTabChatOption({ nativeChatProviders: { claude: false } }, ['claude', 'codex'])
    ).toMatchObject({ engine: 'codex', engines: ['codex'] })
  })

  it('offers an agent beyond Claude and Codex only when it is the new-chat engine', () => {
    expect(buildMobileNewTabChatOption({}, ['claude', 'grok'])).toMatchObject({
      engines: ['claude']
    })
    expect(
      buildMobileNewTabChatOption({ newChatEngine: { agent: 'grok' } }, ['claude', 'grok'])
    ).toMatchObject({ engine: 'grok' })
  })

  it('offers every detected agent the host registered, such as pi', () => {
    expect(
      buildMobileNewTabChatOption({}, ['claude', 'codex', 'pi'], {
        registeredAgents: ['claude', 'codex', 'pi'].map((id) => pluginAgentRow(id))
      })
    ).toMatchObject({ engines: ['claude', 'codex', 'pi'] })
    expect(
      buildMobileNewTabChatOption({}, ['pi'], {
        registeredAgents: ['claude', 'pi'].map((id) => pluginAgentRow(id))
      })
    ).toMatchObject({ engine: 'pi', engines: ['pi'] })
  })

  it('leaves out a detected agent the host did not register, and a registered one that is not installed', () => {
    expect(
      buildMobileNewTabChatOption({}, ['claude', 'codex', 'pi'], {
        registeredAgents: ['codex', 'pi', 'gemini'].map((id) => pluginAgentRow(id))
      })
    ).toMatchObject({ engines: ['codex', 'pi'] })
  })

  it('does not let the new-chat engine setting add an agent the host did not register', () => {
    expect(
      buildMobileNewTabChatOption({ newChatEngine: { agent: 'grok' } }, ['claude', 'grok'], {
        registeredAgents: ['claude'].map((id) => pluginAgentRow(id))
      })
    ).toMatchObject({ engine: 'claude', engines: ['claude'] })
  })

  it.each(['kimi', 'copilot'])(
    'lets the phone select %s only when its host lists the engine',
    (agent) => {
      const settings = { newChatEngine: { agent } }
      const detected = ['claude', agent]
      expect(buildMobileNewTabChatOption(settings, detected)).toMatchObject({
        engine: 'claude',
        engines: ['claude']
      })
      expect(
        buildMobileNewTabChatOption(settings, detected, {
          registeredAgents: detected.map((id) => pluginAgentRow(id))
        })
      ).toMatchObject({ engine: agent, engines: [agent, 'claude'] })
    }
  )

  it('still leaves out a registered engine the owner switched off for chat', () => {
    expect(
      buildMobileNewTabChatOption({ nativeChatProviders: { pi: false } }, ['claude', 'pi'], {
        registeredAgents: ['claude', 'pi'].map((id) => pluginAgentRow(id))
      })
    ).toMatchObject({ engines: ['claude'] })
  })

  it('keeps the built-in engines when the host did not list its agents', () => {
    expect(
      buildMobileNewTabChatOption({}, ['claude', 'pi'], { registeredAgents: null })
    ).toMatchObject({ engines: ['claude'] })
  })

  it('says why Chat cannot start when no engine is installed or on SSH', () => {
    expect(buildMobileNewTabChatOption({}, ['aider'])).toMatchObject({
      engine: null,
      unavailable: 'no-engine'
    })
    expect(buildMobileNewTabChatOption({}, ['claude'], { ssh: true })).toMatchObject({
      engine: null,
      unavailable: 'ssh'
    })
  })
})

describe('plugin agents in the New tab chat entry', () => {
  const pluginAgent = pluginAgentId('acme/pi-bolt', 'pi-bolt')
  const registeredAgents = [
    pluginAgentRow('claude'),
    pluginAgentRow(pluginAgent, { displayName: 'Pi-Bolt' })
  ]

  it('offers a listed plugin agent without a detected CLI, after the built-in engines', () => {
    const chat = buildMobileNewTabChatOption({}, ['claude'], { registeredAgents })
    expect(chat).toMatchObject({
      engines: ['claude', pluginAgent],
      pluginAgents: [{ agent: pluginAgent, name: 'Pi-Bolt' }]
    })
    expect(
      buildMobileNewTabAgentOptions({}, ['claude']).map((option) => option.agent)
    ).not.toContain(pluginAgent)
  })

  it('starts on a plugin agent the owner chose, and names it in the hint', () => {
    const chat = buildMobileNewTabChatOption(
      { newChatEngine: { agent: pluginAgent } },
      ['claude'],
      {
        registeredAgents
      }
    )
    expect(chat?.engine).toBe(pluginAgent)
    expect(chat && newChatStartHint(chat)).toBe('Pi-Bolt')
  })

  it('leaves out a plugin agent switched off for chat', () => {
    const chat = buildMobileNewTabChatOption(
      { nativeChatProviders: { [pluginAgent]: false } },
      ['claude'],
      { registeredAgents }
    )
    expect(chat?.engines).toEqual(['claude'])
    expect(chat).not.toHaveProperty('pluginAgents')
  })
})

describe('the direct Pi-Bolt entry', () => {
  const roster = [
    pluginAgentRow('claude'),
    pluginAgentRow(PI_BOLT_AGENT_ID, { displayName: 'Pi-Bolt' })
  ]

  it('keeps Pi-Bolt out of the generic Chat engines and chooser', () => {
    const chat = buildMobileNewTabChatOption({}, ['claude'], { registeredAgents: roster })
    expect(chat?.engines).toEqual(['claude'])
    expect(chat).not.toHaveProperty('pluginAgents')
    const listed = new Map([
      [PI_BOLT_AGENT_ID, {}],
      ['helper-pabcdef0123', {}]
    ])
    expect(chat && openChatEngines(chat, listed, 'claude')).toEqual([
      'claude',
      'helper-pabcdef0123'
    ])
  })

  it('builds its own entry from the roster with saved model and effort', () => {
    const settings = {
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID },
      agentLaunchDefaults: {
        [PI_BOLT_AGENT_ID]: { model: 'opus', optionValues: { effort: 'high' } }
      }
    }
    expect(buildMobileNewTabPiBoltOption(settings, { registeredAgents: roster })).toMatchObject({
      kind: 'pi-bolt',
      agent: PI_BOLT_AGENT_ID,
      label: 'Pi-Bolt',
      model: 'opus',
      effort: 'high',
      sessionOptions: { model: 'opus', effort: 'high' },
      opensByDefault: true
    })
    const options = buildMobileNewTabOptions(settings, ['claude'], { registeredAgents: roster })
    expect(options.map((option) => option.kind)).toEqual(['chat', 'pi-bolt', 'agent'])
  })

  it('is absent without a roster row or when switched off, and unavailable on SSH', () => {
    expect(buildMobileNewTabPiBoltOption({}, { registeredAgents: null })).toBeNull()
    expect(buildMobileNewTabPiBoltOption({}, {})).toBeNull()
    expect(
      buildMobileNewTabPiBoltOption(
        { nativeChatProviders: { [PI_BOLT_AGENT_ID]: false } },
        { registeredAgents: roster }
      )
    ).toBeNull()
    expect(
      buildMobileNewTabPiBoltOption({}, { registeredAgents: roster, ssh: true })
    ).toMatchObject({ unavailable: 'ssh' })
  })
})
