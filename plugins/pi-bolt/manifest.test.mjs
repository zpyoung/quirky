import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parsePluginManifest } from '@quirky/plugin-sdk/manifest'

const read = (path) => readFileSync(new URL(path, import.meta.url))
const manifest = JSON.parse(read('./quirky-plugin.json').toString('utf8'))

test('the manifest declares the Pi-Bolt agent and nothing that runs as plugin code', () => {
  const parsed = parsePluginManifest(manifest)
  assert.equal(parsed.ok, true, parsed.error)
  const { main, contributes } = parsed.manifest
  assert.equal(main, undefined)
  assert.equal(contributes.chatViews, undefined)
  assert.equal(contributes.agentHarnesses.length, 1)
  const [{ driver, command, args, version, install }] = contributes.agentHarnesses
  assert.deepEqual(
    { driver, command, args, version, install },
    {
      driver: 'pi-rpc',
      command: 'pi-bolt',
      args: [],
      version: { args: ['--version'], label: 'Pi-Bolt', supported: '>=1.5.0 <2.0.0' },
      install: 'brew install opensec-git/tap/pi-bolt'
    }
  )
})

// The phone can't draw an SVG, and the host refuses an agent icon over 32 KiB.
test('the agent icon is a small PNG', () => {
  const icon = read(`./${manifest.contributes.agentHarnesses[0].icon}`)
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(icon.byteLength <= 32 * 1024)
})
