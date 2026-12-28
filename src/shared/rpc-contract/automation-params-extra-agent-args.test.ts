import { describe, expect, it } from 'vitest'
import { AutomationCreate, AutomationUpdate } from './automation-params'
import { PI_BOLT_AGENT_ID } from '../plugins/pi-bolt-agent-id'
import { pluginAgentId } from '../plugins/plugin-agent-id'

const CREATE = {
  name: 'Docs pass',
  prompt: 'Tidy docs',
  agentId: 'claude',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1
}

describe('extraAgentArgs RPC params', () => {
  it('keeps text unchanged, including empty text that clears on update', () => {
    expect(AutomationCreate.parse({ ...CREATE, extraAgentArgs: ' --model "a b" ' })).toMatchObject({
      extraAgentArgs: ' --model "a b" '
    })
    expect(
      AutomationUpdate.parse({ id: 'a', updates: { extraAgentArgs: '' } }).updates
    ).toMatchObject({ extraAgentArgs: '' })
    expect(AutomationUpdate.parse({ id: 'a', updates: {} }).updates.extraAgentArgs).toBeUndefined()
  })

  it('accepts Pi-Bolt only as a chat automation and refuses it as terminal', () => {
    expect(
      AutomationCreate.parse({ ...CREATE, agentId: PI_BOLT_AGENT_ID, launchSurface: 'chat' })
    ).toMatchObject({ agentId: PI_BOLT_AGENT_ID, launchSurface: 'chat' })
    expect(AutomationCreate.safeParse({ ...CREATE, agentId: PI_BOLT_AGENT_ID }).success).toBe(false)
    expect(
      AutomationCreate.safeParse({
        ...CREATE,
        agentId: PI_BOLT_AGENT_ID,
        launchSurface: 'terminal'
      }).success
    ).toBe(false)
    // An update naming an explicit terminal surface with Pi-Bolt is refused; an
    // omitted surface preserves the stored chat surface and is validated merged.
    expect(
      AutomationUpdate.safeParse({
        id: 'a',
        updates: { agentId: PI_BOLT_AGENT_ID, launchSurface: 'terminal' }
      }).success
    ).toBe(false)
    expect(
      AutomationUpdate.parse({ id: 'a', updates: { agentId: PI_BOLT_AGENT_ID } }).updates
    ).toMatchObject({ agentId: PI_BOLT_AGENT_ID })
    // Only Quirky's canonical Pi-Bolt plugin id qualifies; other plugins do not.
    const otherPlugin = pluginAgentId('someone.else', 'other-agent')
    expect(
      AutomationCreate.safeParse({
        ...CREATE,
        agentId: otherPlugin,
        launchSurface: 'chat'
      }).success
    ).toBe(false)
  })

  it.each([null, 42, ['--model', 'opus']])(
    'rejects %j instead of treating it as omitted',
    (value) => {
      expect(AutomationCreate.safeParse({ ...CREATE, extraAgentArgs: value }).success).toBe(false)
      expect(
        AutomationUpdate.safeParse({ id: 'a', updates: { extraAgentArgs: value } }).success
      ).toBe(false)
    }
  )
})
