import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const { path } = JSON.parse(readFileSync('release.json', 'utf8'))
const read = (file) => readFileSync(join(path, file), 'utf8')

test('the packed view asks only for what Quirky supplies and carries no React', () => {
  const manifest = JSON.parse(read('quirky-plugin.json'))
  const [view] = manifest.contributes.chatViews
  const code = read(view.entry)
  const kit = readFileSync('sdk/chat-view.d.ts', 'utf8')
  const required = JSON.parse(read('view/chat-view.requires.json'))

  assert.ok(required.includes('@quirky/plugin-sdk/chat-view#useAgentData'))
  for (const name of required) {
    const [module, member] = name.split('#')
    if (module === '@quirky/plugin-sdk/chat-view') {
      assert.match(kit, new RegExp(`^export (declare )?(function|const) ${member}\\b`, 'm'))
    } else {
      assert.ok(['react', 'react-dom', 'react/jsx-runtime'].includes(module), name)
    }
  }
  assert.doesNotMatch(code, /__(SECRET|CLIENT)_INTERNALS/)
  assert.doesNotMatch(code, /^import /m)
  assert.ok(read(view.style).includes('.pi-bolt-view'))
})

test('the packed extension is one file that does nothing in a Pi outside Quirky', async () => {
  const [{ extension }] = JSON.parse(read('quirky-plugin.json')).contributes.agentHarnesses
  const imports = [...read(extension.entry).matchAll(/^import .* from "(.*)";$/gm)]
  for (const [, module] of imports) {
    assert.match(module, /^node:/)
  }
  const { default: load } = await import(pathToFileURL(resolve(path, extension.entry)))
  load({ on: () => assert.fail('it listened to Pi') })
})
