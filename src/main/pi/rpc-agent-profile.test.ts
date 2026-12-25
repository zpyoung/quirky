import { describe, expect, it } from 'vitest'
import { builtInPiRpcProfile, type PiRpcAgentProfile } from './rpc-agent-profile'
import { pluginPiRpcRuntimeRegistration } from './rpc-runtime-registration'

const given: PiRpcAgentProfile = {
  ...builtInPiRpcProfile(),
  agent: 'pi-bolt-p0123456789',
  displayName: 'Pi-Bolt'
}

describe('a Pi RPC profile', () => {
  it('keeps built-in Pi’s release floor', () => {
    const profile = builtInPiRpcProfile()
    expect(profile).toMatchObject({ agent: 'pi', displayName: 'Pi', extraArgs: [] })
    expect(profile.checkVersion('0.84.0').supported).toBe(true)
    expect(profile.checkVersion('0.83.0').supported).toBe(false)
    expect(profile.checkVersion('1.1.0-beta.1').supported).toBe(false)
  })

  it('registers a plugin agent under its own id, sharing Pi’s history and importing nothing', () => {
    const registration = pluginPiRpcRuntimeRegistration(given, { plugins: null })

    expect(registration.definition.agent).toBe(given.agent)
    expect(registration.transcriptImport).toBeNull()
    expect(registration.sessionHistory.rowAgents).toEqual(['pi'])
    expect(registration.launchCheck).toBeUndefined()
  })
})
