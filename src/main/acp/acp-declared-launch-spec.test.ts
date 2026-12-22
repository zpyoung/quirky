import { describe, expect, it, vi } from 'vitest'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'
import { declaredAcpLaunchSpec } from './acp-declared-launch-spec'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'

const AGENT = 'helper-pabcdef0123'

const spec = declaredAcpLaunchSpec({
  agent: AGENT,
  displayName: () => 'Helper',
  command: () => '/plugins/bolt/bin/helper',
  args: () => ['--acp'],
  pinStart: () => async (_program, start) => start(),
  verifyLaunch: async () => {
    throw new Error('Helper needs your approval.')
  }
})

describe('a declared ACP agent', () => {
  it('has the generic defaults and nothing Quirky knows only about a built-in', () => {
    expect(spec.loginCommand).toEqual([])
    expect(spec.installDirectories({ env: {}, homePath: '/home/test' })).toEqual([])
    expect(spec.transcriptImport).toBeNull()
    expect(spec.sessionHistory.rowAgents).toEqual([])
    expect(spec.args({ fullAccess: true })).toEqual(['--acp'])
    expect(acpStructuredAgentDefinition(spec)).toMatchObject({
      agent: AGENT,
      handleTransport: 'acp'
    })
  })

  it('spawns nothing for a model listing its checks refuse', async () => {
    const connectSession = vi.fn()
    const probe = createAcpModelCatalogProbe(spec, {
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      dataDirectory: '/state',
      connectSession
    })

    await expect(
      probe({ variable: 'HOME', path: '/home/test' }, { workspacePath: '/repo' })
    ).rejects.toThrow('needs your approval')
    expect(connectSession).not.toHaveBeenCalled()
  })
})
