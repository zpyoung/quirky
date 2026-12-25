import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { PLUGIN_AGENT_ICON_MAX_BYTES } from '../../shared/plugins/plugin-agent-manifest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  validateDeclaredPluginArtifacts,
  validateDiscoveredPluginArtifacts
} from './plugin-artifact-validation'

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  pluginApi: 2,
  id: 'pibolt',
  publisher: 'lab',
  name: 'Pi-Bolt',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  requires: { agentHarness: 1, chatView: 1 },
  capabilities: [{ kind: 'agentHarness:run' }, { kind: 'chatView:appCode' }],
  contributes: {
    agentHarnesses: [
      {
        id: 'pi-bolt',
        title: 'Pi-Bolt',
        icon: 'icon.png',
        driver: 'acp',
        command: 'pi-bolt',
        args: [],
        version: { label: 'Pi-Bolt', supported: '>=1.5.0' }
      }
    ],
    chatViews: [
      { id: 'board', title: 'Board', entry: 'view.mjs', style: 'view.css', defaultFor: [] }
    ]
  }
})

it('requires the declared icon and view files, with the icon within its limit', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-artifacts-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const validate = () => validateDeclaredPluginArtifacts(root, manifest)
  writeFileSync(join(root, 'icon.png'), 'x'.repeat(PLUGIN_AGENT_ICON_MAX_BYTES + 1))
  writeFileSync(join(root, 'view.mjs'), '')

  await expect(validate()).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('icon.png')
  })
  writeFileSync(join(root, 'icon.png'), 'x')
  await expect(validate()).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('view.css')
  })
  writeFileSync(join(root, 'view.css'), '')
  await expect(validate()).resolves.toEqual({ ok: true })
})

it('lets an agent work without its extension file, but never with one outside the plugin', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-artifacts-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const plugin = join(root, 'plugin')
  mkdirSync(plugin)
  const outside = join(root, 'extension.mjs')
  writeFileSync(outside, '')
  const [agent] = manifest.contributes.agentHarnesses ?? []
  const withExtension = pluginManifestSchema.parse({
    ...manifest,
    requires: { agentHarness: 1 },
    capabilities: [{ kind: 'agentHarness:run' }],
    contributes: {
      agentHarnesses: [
        {
          ...agent,
          icon: undefined,
          driver: 'pi-rpc',
          extension: { entry: 'extension.mjs', modules: ['run-summary'] }
        }
      ]
    }
  })

  await expect(validateDeclaredPluginArtifacts(plugin, withExtension)).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('extension.mjs')
  })
  await expect(validateDiscoveredPluginArtifacts(plugin, withExtension)).resolves.toEqual({
    ok: true
  })
  symlinkSync(outside, join(plugin, 'extension.mjs'))
  await expect(validateDiscoveredPluginArtifacts(plugin, withExtension)).resolves.toMatchObject({
    ok: false
  })
})
