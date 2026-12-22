import { describe, expect, it, vi } from 'vitest'
import { builtInPiRpcProfile } from './rpc-agent-profile'
import { createPiModelCatalogProbe, piModelCatalogFromListing } from './rpc-model-catalog-probe'

const TABLE = [
  'provider   model            context  max-out  thinking  images',
  'anthropic  claude-sonnet-4  200K     64K      yes       yes',
  'openai     gpt-4o-mini      128K     16K      no        yes'
].join('\n')

describe('Pi model catalog', () => {
  it('reuses the listing identity, with the levels every reasoning model keeps and no default', () => {
    expect(piModelCatalogFromListing(TABLE)).toEqual([
      {
        id: 'anthropic/claude-sonnet-4',
        label: expect.any(String),
        isDefault: false,
        efforts: ['off', 'minimal', 'low', 'medium', 'high'].map((level) => ({
          value: level,
          label: level
        }))
      },
      { id: 'openai/gpt-4o-mini', label: expect.any(String), isDefault: false, efforts: [] }
    ])
  })

  it('lists under the pinned account with the chat launch env, through the shared runner', async () => {
    const runListing = vi.fn(async () => TABLE)
    const probe = createPiModelCatalogProbe({
      resolveEnvironment: async () => ({
        PATH: '/usr/bin',
        HOME: '/home/user',
        QUIRKY_PANE_KEY: 'p'
      }),
      resolveCommand: () => '/opt/pi/bin/pi',
      probeVersion: async () => true,
      homePath: '/home/user',
      runListing
    })
    const success = await probe({ variable: 'PI_CODING_AGENT_DIR', path: '/homes/pi-a' })
    expect(success.models).toHaveLength(2)
    expect(runListing).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '/opt/pi/bin/pi',
        args: ['--list-models'],
        env: expect.objectContaining({ PI_CODING_AGENT_DIR: '/homes/pi-a' })
      }),
      { site: 'pi-model-catalog-probe' }
    )
  })

  it('reads a plugin agent that listed no model as signed out, and built-in Pi as failed', async () => {
    const listed = (profile: boolean, runListing: () => Promise<string>) =>
      createPiModelCatalogProbe({
        resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
        resolveCommand: () => '/opt/pi/bin/pi',
        probeVersion: async () => true,
        runListing,
        ...(profile
          ? {
              profile: {
                ...builtInPiRpcProfile(undefined, () => '/opt/bolt/bin/pi-bolt'),
                agent: 'pi-bolt-p0123456789',
                displayName: 'Pi-Bolt'
              }
            }
          : {})
      })({ variable: 'PI_CODING_AGENT_DIR', path: '/homes/pi-a' })
    // What pi-bolt 1.5.0 prints with no provider signed in.
    const none = async () =>
      [
        'No models available. Use /login to log into a provider via OAuth or API key. See:',
        '  /opt/pi-bolt/docs/providers.md',
        '  /opt/pi-bolt/docs/models.md'
      ].join('\n')
    const broken = async (): Promise<string> => {
      throw new Error('pi-bolt exited with code 1')
    }

    await expect(listed(true, none)).rejects.toMatchObject({
      unavailable: { reason: 'notSignedIn' }
    })
    await expect(listed(true, async () => TABLE)).resolves.toMatchObject({
      models: [{ id: 'anthropic/claude-sonnet-4' }, { id: 'openai/gpt-4o-mini' }]
    })
    const empty = async () => ''
    await expect(listed(false, empty)).rejects.toThrow('pi listed no models')
    await expect(listed(false, empty)).rejects.not.toHaveProperty('unavailable')
    await expect(listed(true, broken)).rejects.toThrow('exited with code 1')
    await expect(listed(true, broken)).rejects.not.toHaveProperty('unavailable')
  })

  it('lists nothing from a Pi that runs no structured chat', async () => {
    const runListing = vi.fn()
    const probe = createPiModelCatalogProbe({
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/opt/pi/bin/pi',
      probeVersion: async () => false,
      runListing
    })
    await expect(probe({ variable: 'PI_CODING_AGENT_DIR', path: '/homes/pi-a' })).rejects.toThrow(
      /does not run structured chats/
    )
    expect(runListing).not.toHaveBeenCalled()
  })
})
