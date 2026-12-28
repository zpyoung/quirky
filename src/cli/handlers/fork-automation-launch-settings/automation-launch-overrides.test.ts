import { describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import {
  assertAutomationLaunchOverridesRuntimeSupported,
  getAutomationLaunchOverridesForCreate,
  getAutomationLaunchOverridesForEdit,
  resetAutomationLaunchOverridesForAgentChange
} from './automation-launch-overrides'

const flags = (values: Record<string, string>): Map<string, string | boolean> =>
  new Map(Object.entries(values))

describe('automation CLI launch overrides', () => {
  it('parses and validates create fields', () => {
    expect(
      getAutomationLaunchOverridesForCreate(flags({ model: 'sonnet', effort: 'high' }), 'claude')
    ).toEqual({
      model: 'sonnet',
      optionValues: { effort: 'high' }
    })
  })

  it('rejects unsupported models and effort without a model', () => {
    expect(() =>
      getAutomationLaunchOverridesForCreate(flags({ model: 'custom' }), 'gemini')
    ).toThrow('does not support model custom')
    expect(() =>
      getAutomationLaunchOverridesForCreate(flags({ effort: 'high' }), 'claude')
    ).toThrow('--effort requires --model')
    expect(() =>
      getAutomationLaunchOverridesForCreate(flags({ model: 'sonnet' }), 'hermes')
    ).toThrow('does not support launch-time model selection')
    expect(() =>
      getAutomationLaunchOverridesForCreate(flags({ model: 'inherit' }), 'claude')
    ).toThrow('only supported by automations edit')
  })

  it('validates Pi-Bolt models and efforts against the Pi catalog', () => {
    expect(
      getAutomationLaunchOverridesForCreate(
        flags({ model: 'provider/model-x', effort: 'high' }),
        PI_BOLT_AGENT_ID
      )
    ).toEqual({ model: 'provider/model-x', optionValues: { effort: 'high' } })
    expect(() =>
      getAutomationLaunchOverridesForCreate(
        flags({ model: 'provider/model-x', effort: 'turbo' }),
        PI_BOLT_AGENT_ID
      )
    ).toThrow('Agent pi-bolt model provider/model-x does not support effort turbo.')
    expect(
      getAutomationLaunchOverridesForEdit({
        flags: flags({ effort: 'low' }),
        agent: PI_BOLT_AGENT_ID,
        current: { model: 'provider/model-x' }
      })
    ).toEqual({ model: 'provider/model-x', optionValues: { effort: 'low' } })
  })

  it('allows opaque models only for catalogs with unknown-model options', () => {
    expect(
      getAutomationLaunchOverridesForCreate(
        flags({ model: 'future-claude', effort: 'max' }),
        'claude'
      )
    ).toEqual({ model: 'future-claude', optionValues: { effort: 'max' } })
  })

  it('clears structured values after an agent change', () => {
    expect(
      resetAutomationLaunchOverridesForAgentChange({
        model: 'sonnet',
        optionValues: { effort: 'high' }
      })
    ).toBeNull()
    expect(resetAutomationLaunchOverridesForAgentChange({})).toBeUndefined()
  })

  it('merges sparse edit fields without erasing unmentioned values', () => {
    expect(
      getAutomationLaunchOverridesForEdit({
        flags: flags({ effort: 'high' }),
        agent: 'claude',
        current: { model: 'sonnet' }
      })
    ).toEqual({
      model: 'sonnet',
      optionValues: { effort: 'high' }
    })
  })

  it('uses inherit to clear edit fields and collapses an empty override to null', () => {
    expect(
      getAutomationLaunchOverridesForEdit({
        flags: flags({ model: 'inherit' }),
        agent: 'claude',
        current: { model: 'sonnet', optionValues: { effort: 'high' } }
      })
    ).toEqual({ optionValues: { effort: 'high' } })
    expect(
      getAutomationLaunchOverridesForEdit({
        flags: flags({ model: 'inherit', effort: 'inherit' }),
        agent: 'claude',
        current: { model: 'sonnet', optionValues: { effort: 'high' } }
      })
    ).toBeNull()
    expect(
      getAutomationLaunchOverridesForEdit({
        flags: flags({ effort: 'inherit' }),
        agent: 'claude',
        current: { optionValues: { effort: 'high' } }
      })
    ).toBeNull()
  })

  it('preflights runtime capability only for launch-setting mutations', async () => {
    const call = vi.fn().mockResolvedValue({
      result: { capabilities: [AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY] }
    })
    await assertAutomationLaunchOverridesRuntimeSupported(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preflight only calls client.call, which the double provides.
      { call } as never,
      flags({ model: 'opus' })
    )
    expect(call).toHaveBeenCalledWith('status.get')

    call.mockClear()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preflight only calls client.call, which the double provides.
    await assertAutomationLaunchOverridesRuntimeSupported({ call } as never, new Map())
    expect(call).not.toHaveBeenCalled()
  })

  it('blocks a mixed-version runtime before mutation', async () => {
    const call = vi.fn().mockResolvedValue({ result: { capabilities: [] } })
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preflight only calls client.call, which the double provides.
      assertAutomationLaunchOverridesRuntimeSupported({ call } as never, flags({ model: 'opus' }))
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
  })
})
