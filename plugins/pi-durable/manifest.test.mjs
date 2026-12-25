import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (path) => readFileSync(new URL(path, import.meta.url))
const [agent] = JSON.parse(read('./quirky-plugin.json').toString('utf8')).contributes.agentHarnesses

test('the shipped program reports a version the manifest accepts', () => {
  const program = fileURLToPath(new URL(agent.command, import.meta.url))
  const reported = execFileSync(process.execPath, [program, '--version'], { encoding: 'utf8' })
  const [, major, minor] = reported.match(new RegExp(`${agent.version.label} (\\d+)\\.(\\d+)\\.`))
  assert.equal(agent.version.supported, `>=${major}.${minor}.0 <${major}.${Number(minor) + 1}.0`)
})

// The phone can't draw an SVG, and the host refuses an agent icon over 32 KiB.
test('the agent icon is a small PNG', () => {
  const icon = read(`./${agent.icon}`)
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(icon.byteLength <= 32 * 1024)
})
