import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  applyResourceFrame,
  readProviderFrame,
  readResourceAddress,
  resolveResourceVersion
} from '@quirky/plugin-sdk/live-resources'
import {
  PROVIDER_FRAME_FIXTURES,
  RESOURCE_ADDRESS_FIXTURES,
  RESOURCE_FRAME_FIXTURES
} from '@quirky/plugin-sdk/live-resources-fixtures'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

const manifest = JSON.parse(readFileSync(new URL('./quirky-plugin.json', import.meta.url), 'utf8'))
const [declared] = manifest.contributes.liveResources
const [v1, v2] = declared.versions
const projectKey = 'project:p1'
const commands = ['live.build', 'builds.record', 'board.show']
const prepare = () => preparePlugin(plugin, commands)
const provider = 'lab.build-source'

/** Stands in for a host, with this plugin's own provider playing the plugin it reads from. */
function hostFor(invokeProvider, { schemas = [1, 2] } = {}) {
  const host = { offered: declared, granted: true, requests: [], frames: [] }
  const open = async ({ projectKey: scope, resource, since }) => {
    if (!host.granted) {
      throw new Error('scope_denied')
    }
    const saved = 'version' in resource ? resource : null
    const { keyspace } = host.offered
    const version = resolveResourceVersion(saved, host.offered, { contracts: [1], schemas })
    if (!version.ok) {
      return { status: 'unavailable', reason: version.reason }
    }
    const { type, key } = resource
    const { schema, fields } = version
    const request = { type, key, schema, since: since ?? null }
    host.requests.push(request)
    const reading = readProviderFrame(await invokeProvider('live.build', {}, request), {
      ...request,
      fields
    })
    assert.equal(reading.ok, true, reading.reason)
    if (reading.frame.kind === 'missing') {
      return { status: 'unavailable', reason: 'missing' }
    }
    host.frames.push(reading.frame)
    const address = {
      version: 1,
      hostId: 'local',
      provider,
      projectKey: scope,
      type,
      keyspace,
      key
    }
    return {
      status: 'open',
      frame: {
        contract: 1,
        address: { ...address, schema },
        expiresAt: Date.now() + 60_000,
        ...reading.frame
      }
    }
  }
  return { host, ctx: { liveResources: { open } } }
}

async function probe(options) {
  const source = await prepare()
  const reader = await prepare()
  const record = (step, status, build = 'bld_1') =>
    source('builds.record', {}, { build, step, title: `Build ${step}`, status, costMicros: 1200 })
  await record('linux', 'running')
  await record('mac', 'queued')
  const { host, ctx } = hostFor(source, options)
  const show = (target = { key: 'bld_1' }) => reader('board.show', ctx, { projectKey, ...target })
  return { host, record, show }
}

test('gives each reader only the fields of the version it knows', async () => {
  const old = await (await probe({ schemas: [1] })).show()
  assert.deepEqual(old.steps.linux, { title: 'Build linux', status: 'running' })
  const current = await (await probe()).show()
  assert.deepEqual(current.steps.linux.cost, { micros: 1200, currency: 'USD' })
})

test('continues from the held view and receives only what changed', async () => {
  const { host, record, show } = await probe()
  await show()
  await record('linux', 'failed')
  await record('linux', 'passed')
  const next = await show()
  assert.equal(next.state, 'current')
  assert.equal(next.steps.linux.status, 'passed')
  assert.equal(next.steps.mac.status, 'queued')
  assert.deepEqual(
    host.frames.map(({ kind }) => kind),
    ['snapshot', 'change']
  )
  assert.deepEqual(
    host.frames[1].changed.map(({ id }) => id),
    ['linux']
  )
})

test('shows nothing after a grant is lost and starts over once it returns', async () => {
  const { host, show } = await probe()
  await show()
  host.granted = false
  await assert.rejects(show(), /scope_denied/)
  host.granted = true
  await show()
  assert.equal(host.requests.at(-1).since, null)
})

test('never continues a held view with a build that took over its key', async () => {
  const { host, show } = await probe()
  await show()
  host.offered = { ...declared, keyspace: 2 }
  assert.deepEqual(await show(), { status: 'unavailable', reason: 'replaced' })
})

test('reopens a saved address as the same build or not at all', async () => {
  const before = await probe()
  const { address } = await before.show()
  assert.equal(readResourceAddress(JSON.parse(JSON.stringify(address))).ok, true)

  const reloaded = await probe()
  await reloaded.record('linux', 'passed')
  assert.equal((await reloaded.show({ address })).steps.linux.status, 'passed')
  reloaded.host.offered = { ...declared, versions: [{ ...v2, schema: 3 }] }
  assert.deepEqual(await reloaded.show({ address }), {
    status: 'unavailable',
    reason: 'unsupported_version'
  })
  reloaded.host.offered = { ...declared, keyspace: 2 }
  assert.deepEqual(await reloaded.show({ address }), { status: 'unavailable', reason: 'replaced' })
  reloaded.host.offered = declared
  const other = { ...address, key: 'bld_2' }
  assert.deepEqual(await reloaded.show({ address: other }), {
    status: 'unavailable',
    reason: 'missing'
  })
})

test('restarts a view when the source restarts', async () => {
  const first = await prepare()
  const second = await prepare()
  const step = { build: 'bld_1', step: 'linux', title: 'Build linux' }
  await first('builds.record', {}, { ...step, status: 'passed' })
  await second('builds.record', {}, { ...step, status: 'queued' })
  let current = first
  const { host, ctx } = hostFor((...call) => current(...call))
  const reader = await prepare()
  const show = () => reader('board.show', ctx, { projectKey, key: 'bld_1' })
  assert.equal((await show()).steps.linux.status, 'passed')
  current = second
  assert.equal((await show()).steps.linux.status, 'queued')
  assert.equal(host.frames.at(-1).reset, 'epoch_changed')
})

test('declares exactly the fields that each version of its provider sends', async () => {
  const source = await prepare()
  const step = { build: 'bld_1', step: 'linux', title: 'Linux', status: 'passed', costMicros: 5 }
  await source('builds.record', {}, step)
  const read = (schema) =>
    source('live.build', {}, { type: 'build', key: 'bld_1', schema, since: null })
  for (const { schema, fields } of [v1, v2]) {
    assert.equal(readProviderFrame(await read(schema), { schema, fields, since: null }).ok, true)
  }
  const { fields } = v1
  const leaked = { ...(await read(2)), cursor: (await read(1)).cursor }
  assert.deepEqual(readProviderFrame(leaked, { schema: 1, fields, since: null }), {
    ok: false,
    reason: 'undeclared_field'
  })
})

test('the packed SDK agrees with every golden fixture', () => {
  for (const { name, saved, offered, reader, outcome } of RESOURCE_ADDRESS_FIXTURES) {
    const reading = readResourceAddress(saved)
    const result = reading.ok ? resolveResourceVersion(reading.address, offered, reader) : reading
    assert.deepEqual(
      result.ok ? { schema: result.schema } : { reason: result.reason },
      outcome,
      name
    )
  }
  for (const { name, request, value, outcome } of PROVIDER_FRAME_FIXTURES) {
    const result = readProviderFrame(value, request)
    assert.equal(result.ok ? 'accepted' : result.reason, outcome, name)
  }
  for (const { name, expected, frames, outcomes } of RESOURCE_FRAME_FIXTURES) {
    let held = null
    for (const [index, frame] of frames.entries()) {
      const result = applyResourceFrame(held, frame, expected)
      const { status } = result
      assert.equal(status === 'refused' ? result.reason : status, outcomes[index], name)
      held = status === 'updated' ? result.view : status === 'closed' ? null : held
    }
  }
})
