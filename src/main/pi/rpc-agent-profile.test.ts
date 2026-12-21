import { describe, expect, it, vi } from 'vitest'
import type { PluginAgentHarness } from '../../shared/plugins/plugin-agent-manifest'
import { builtInPiRpcProfile, pluginPiRpcAgentProfile } from './rpc-agent-profile'
import { pluginPiRpcRuntimeRegistration } from './rpc-runtime-registration'

const harness: PluginAgentHarness = {
  id: 'pi-bolt',
  title: 'Pi-Bolt',
  driver: 'pi-rpc',
  command: 'pi-bolt',
  args: ['--provider', 'fake', '--model', 'fake'],
  version: { args: ['--version'], label: 'Pi-Bolt', supported: '>=1.4.0 <2.0.0' }
}
const approved = { agent: 'pi-bolt-p0123456789', harness, rootDir: '/plugins/bolt' }

describe('a plugin agent’s Pi profile', () => {
  it.each([
    ['Pi-Bolt 1.5.0, Pi 1.10.0, darwin-arm64, JIT off', true, '1.5.0'],
    ['Pi-Bolt 0.9.2, Pi 1.10.0', false, '0.9.2'],
    ['Pi-Bolt 2.0.0', false, '2.0.0'],
    ['Pi-Bolt 1.5.0-rc.1', false, '1.5.0-rc.1'],
    ['pi 1.5.0', false, null],
    [`${' '.repeat(4096)}Pi-Bolt 1.5.0`, false, null]
  ])('reads the version after its label: %s', (output, supported, found) => {
    expect(pluginPiRpcAgentProfile(approved).checkVersion(output)).toEqual({ supported, found })
  })

  it('passes --skill only to a program that names an upstream Pi release taking it', () => {
    const profile = pluginPiRpcAgentProfile(approved)
    expect(profile.supportsSkillFlag('Pi-Bolt 1.5.0 (Pi 1.10.0)')).toBe(true)
    expect(profile.supportsSkillFlag('Pi-Bolt 1.5.0')).toBe(false)
  })

  it('looks a bare command up and takes a ./ command from the plugin folder', () => {
    const resolve = vi.fn(() => '/host/bin/pi-bolt')
    const env = { PATH: '/host/bin', HOME: '/host/home' }
    expect(pluginPiRpcAgentProfile(approved, resolve).resolveCommand(env)).toBe('/host/bin/pi-bolt')
    expect(resolve).toHaveBeenCalledWith('pi-bolt', {
      pathEnv: '/host/bin',
      homePath: '/host/home'
    })
    const local = { ...approved, harness: { ...harness, command: './bin/run' } }
    expect(pluginPiRpcAgentProfile(local).resolveCommand(env)).toBe('/plugins/bolt/bin/run')
  })

  it('refuses a declaration for another driver', () => {
    const acp = { ...approved, harness: { ...harness, driver: 'acp' as const } }
    expect(() => pluginPiRpcAgentProfile(acp)).toThrow('pi-rpc')
  })

  it('keeps built-in Pi’s release floor', () => {
    const profile = builtInPiRpcProfile()
    expect(profile).toMatchObject({ agent: 'pi', displayName: 'Pi', extraArgs: [] })
    expect(profile.checkVersion('0.84.0').supported).toBe(true)
    expect(profile.checkVersion('0.83.0').supported).toBe(false)
    expect(profile.checkVersion('1.1.0-beta.1').supported).toBe(false)
  })

  it('registers under its own id, sharing Pi’s history rows and importing no session', () => {
    const registration = pluginPiRpcRuntimeRegistration(approved)
    expect(registration.definition.agent).toBe(approved.agent)
    expect(registration.transcriptImport).toBeNull()
    expect(registration.sessionHistory).toMatchObject({
      rowAgents: ['pi'],
      binaryNames: ['pi-bolt']
    })
  })
})
