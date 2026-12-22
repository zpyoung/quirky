import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { FULL_SHARD_COUNT } from './ci-unit-selection.mjs'
import { unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import {
  finishModuleCache,
  moduleCacheIdentity,
  prepareModuleCache
} from './ci-unit-module-cache.mjs'

const temporary = []
afterEach(() => {
  for (const directory of temporary.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function options() {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-unit-cache-identity-'))
  temporary.push(directory)
  return {
    root: directory,
    cacheRoot: directory,
    policyHash: 'a'.repeat(64),
    installedLockHash: 'b'.repeat(64),
    versions: { node: '24.21.0', bun: '1.4.3', vitest: '5.1.0' },
    shard: { index: 1, count: 5 },
    platform: 'linux',
    arch: 'arm64',
    nodeEnv: 'test',
    namespace: ''
  }
}

describe('persistent unit module cache boundary', () => {
  it('separates hosts, runtimes, config, lockfiles, roots, shards and experiments', () => {
    const original = options()
    const identity = moduleCacheIdentity(original)
    const anotherRoot = options().root
    for (const update of [
      { root: anotherRoot },
      { policyHash: 'c'.repeat(64) },
      { installedLockHash: 'd'.repeat(64) },
      { platform: 'darwin' },
      { arch: 'x64' },
      { nodeEnv: 'production' },
      { namespace: 'comparison' },
      { shard: { index: 2, count: 5 } },
      { shard: { index: 1, count: 10 } },
      { versions: { ...original.versions, node: '26.6.0' } },
      { versions: { ...original.versions, bun: '1.4.4' } },
      { versions: { ...original.versions, vitest: '5.0.4' } }
    ]) {
      const next = moduleCacheIdentity({ ...original, ...update })
      expect(next.key).not.toBe(identity.key)
      expect(next.path).toBe(identity.path)
    }
    expect(moduleCacheIdentity(original)).toEqual(identity)
  })

  it.each([
    { cacheRoot: '' },
    { policyHash: '' },
    { installedLockHash: '' },
    { versions: { node: '24', bun: '1.4.3', vitest: '5.0.3' } },
    { shard: { index: 0, count: 5 } },
    { shard: { index: 6, count: 5 } }
  ])('refuses an incomplete identity %j', (update) => {
    expect(() => moduleCacheIdentity({ ...options(), ...update })).toThrow('incomplete')
  })

  it.each([false, true])(
    'starts cold and discards unusable restored bytes (hit %s)',
    async (hit) => {
      const identity = moduleCacheIdentity(options())
      mkdirSync(identity.path)
      writeFileSync(join(identity.path, 'untrusted'), 'throw Error("must not execute")')
      const prepared = await prepareModuleCache(identity, { restoreHit: hit })
      expect(prepared.available).toBe(false)
      expect(prepared.validationMs).toBeGreaterThanOrEqual(0)
      expect(() => readFileSync(join(identity.path, 'untrusted'))).toThrow()
    }
  )
  async function sealProducerCache(identity) {
    mkdirSync(identity.path)
    writeFileSync(
      join(identity.path, '_metadata.json'),
      JSON.stringify({ lockfileHash: identity.installedLockHash.slice(0, 8) })
    )
    const metadata = [
      { id: '1', file: '1', imports: '2', mappings: false, hasCoverageData: false },
      join(identity.root, 'source.ts'),
      { urls: '3', ids: '4' },
      [],
      {}
    ]
    writeFileSync(
      join(identity.path, 'a'.repeat(40)),
      `export const value = 1\n//# vitestCache=${Buffer.from(JSON.stringify(metadata)).toString('base64')}`
    )
    return finishModuleCache(identity, { sourceSha: 'a'.repeat(40) })
  }

  it('restores a matching cache from an earlier source without copying evaluated state', async () => {
    const identity = moduleCacheIdentity(options())
    const produced = await sealProducerCache(identity)
    expect(produced.entries).toBe(2)
    const prepared = await prepareModuleCache(
      { ...identity, sourceSha: 'b'.repeat(40) },
      { restoreHit: true }
    )
    expect(prepared).toMatchObject({
      available: true,
      entries: produced.entries,
      bytes: produced.bytes,
      producerSourceSha: 'a'.repeat(40)
    })
  })

  it('discards a sealed archive when the supplied key mismatches despite an exact restore hit', async () => {
    const original = options()
    const identity = moduleCacheIdentity(original)
    const produced = await sealProducerCache(identity)
    expect(produced.entries).toBe(2)
    // only the policy hash differs, so validation can reject on nothing but the manifest key
    const next = moduleCacheIdentity({ ...original, policyHash: 'c'.repeat(64) })
    expect(next.path).toBe(identity.path)
    expect(next.key).not.toBe(identity.key)
    const prepared = await prepareModuleCache(next, { restoreHit: true })
    expect(prepared).toMatchObject({
      available: false,
      reason: expect.stringContaining('cache manifest identity mismatch')
    })
    expect(() => readFileSync(join(identity.path, '_metadata.json'))).toThrow()
    expect(() => readFileSync(join(identity.path, 'a'.repeat(40)))).toThrow()
  })
})

it('uses an optional exact restore after install and saves successful scoped producers', () => {
  const workflow = parse(readFileSync('.github/workflows/unit-tests.yml', 'utf8'))
  const steps = workflow.jobs.test.steps
  const dependencies = steps.findIndex(
    (step) => step.uses === './.github/actions/install-node-dependencies'
  )
  const identity = steps.findIndex((step) => step.id === 'module-cache')
  const restore = steps.findIndex((step) => step.id === 'module-cache-restore')
  const prepare = steps.findIndex((step) => step.run?.endsWith('ci-unit-module-cache.mjs prepare'))
  const tests = steps.findIndex((step) => step.name === 'Test shard')
  const seal = steps.find((step) => step.id === 'module-cache-seal')
  const save = steps.find((step) => step.uses === 'actions/cache/save@v5')
  expect(identity).toBeGreaterThan(dependencies)
  expect(restore).toBeGreaterThan(identity)
  expect(prepare).toBeGreaterThan(restore)
  expect(tests).toBeGreaterThan(prepare)
  expect(steps[restore].uses).toBe('actions/cache/restore@v5')
  expect(steps[restore].with['restore-keys']).toBeUndefined()
  expect(steps[restore]['continue-on-error']).toBe(true)
  expect(seal.if).toContain('success()')
  expect(seal.if).toContain("github.event_name == 'pull_request'")
  expect(seal.if).toContain("github.ref == 'refs/heads/main'")
  expect(seal.if).toContain("github.event_name != 'pull_request'")
  expect(seal.if).toContain("inputs.module_cache_seed && github.event_name == 'workflow_dispatch'")
  expect(save.if).toBe("steps.module-cache-seal.outputs.ready == 'true'")
  expect(save.with.key).toBe(steps[restore].with.key)
  expect(workflow.on.workflow_call.inputs.module_cache.default).toBe('off')
  expect(workflow.on.workflow_call.inputs.run_relay_integration.default).toBe(true)
})

it('retains four workers on ARM runners only', () => {
  const workflow = parse(readFileSync('.github/workflows/unit-tests.yml', 'utf8'))
  const step = workflow.jobs.test.steps.find((step) => step.name === 'Test shard')
  const expression = [...step.run.matchAll(/\$\{\{(.+?)\}\}/g)].find((match) =>
    match[1].includes('--maxWorkers')
  )[1]
  expect(
    runInNewContext(expression, {
      runner: { arch: 'ARM64' },
      inputs: { runner: 'ubuntu-24.04-arm' }
    })
  ).toBe('--maxWorkers=4')
  expect(
    runInNewContext(expression, { runner: { arch: 'X64' }, inputs: { runner: 'ubuntu-latest' } })
  ).toBe('')
})

it('runs full same-source controls serially at PR capacity and includes producer costs', () => {
  const workflow = parse(readFileSync('.github/workflows/ci-diagnostics.yml', 'utf8'))
  const { baseline, producer, warm } = workflow.jobs
  expect(producer.needs).toBe('baseline')
  expect(warm.needs).toBe('producer')
  for (const job of [baseline, producer, warm]) {
    expect(job.uses).toBe('./.github/workflows/unit-tests.yml')
    expect(job.with.node_versions).toBeUndefined()
    expect(job.with.runner).toBeUndefined()
    expect(JSON.parse(job.with.shards)).toEqual(unitShardMatrix(FULL_SHARD_COUNT))
    expect(job.with.phase_diagnostics).toBe(true)
  }
  expect(producer.with.module_cache).toBe('cold')
  expect(producer.with.module_cache_seed).toBe(true)
  expect(warm.with.module_cache).toBe('warm')
  expect(warm.with.module_cache_namespace).toBe(producer.with.module_cache_namespace)
})
