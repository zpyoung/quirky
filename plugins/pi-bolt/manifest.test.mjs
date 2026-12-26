import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url))
const manifest = JSON.parse(read('./quirky-plugin.json').toString('utf8'))

test('the manifest declares the Pi-Bolt agent, its extension and its view, and no worker', () => {
  const { main, contributes } = manifest
  assert.equal(main, undefined)
  assert.equal(contributes.agentHarnesses.length, 1)
  const [{ driver, command, args, version, install, extension }] = contributes.agentHarnesses
  assert.deepEqual(
    { driver, command, args, version, install, extension },
    {
      driver: 'pi-rpc',
      command: 'pi-bolt',
      args: [],
      version: { label: 'Pi-Bolt', supported: '>=1.5.0 <2.0.0' },
      install: 'brew install opensec-git/tap/pi-bolt',
      extension: {
        entry: 'extension/index.mjs',
        modules: [
          'run-summary',
          'check-plan',
          'check-correction',
          'shorter-output',
          'pinned-context',
          'trajectory',
          'trajectory-history',
          'tool-selection',
          'present',
          'language-tools',
          'edit-versions',
          'change-impact',
          'delegation',
          'ownership',
          'project-knowledge'
        ]
      }
    }
  )
  assert.deepEqual(contributes.chatViews, [
    {
      id: 'pi-bolt',
      title: 'Pi-Bolt',
      entry: 'view/index.mjs',
      style: 'view/index.css',
      defaultFor: ['pi-bolt']
    }
  ])
})

// `quirky plugin pack` fills in its own version. One typed here could name a Quirky that can't read
// the extension, and would then fail on the manifest instead of asking for an update.
test('the oldest Quirky it asks for is the one that packs it', () => {
  assert.equal(manifest.engines.quirky, '>=__FIRST_V2_HOST__')
})

// The phone can't draw an SVG, and the host refuses an agent icon over 32 KiB.
test('the agent icon is a small PNG', () => {
  const icon = read(`./${manifest.contributes.agentHarnesses[0].icon}`)
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(icon.byteLength <= 32 * 1024)
})

test("the view's styles take every color from a theme variable", () => {
  const css = read('./src/chat-view/pi-bolt.css').toString('utf8')
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/i)
})
