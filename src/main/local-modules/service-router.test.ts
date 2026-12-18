import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BroadcastChannel } from 'node:worker_threads'
import { build } from 'esbuild'
import { z } from 'zod'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import type { LocalModuleCompiledEntry } from '../../shared/local-modules/artifacts'
import { createServiceRouter, type ServiceDefinition } from './service-router'

const resets: (() => void)[] = []
let directory: string | undefined
let entryPath: string

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-service-router-test-'))
  entryPath = join(directory, 'worker-entry.cjs')
  await build({
    entryPoints: [resolve('src/main/local-modules/worker-entry.ts')],
    outfile: entryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(() => {
  for (const reset of resets.splice(0)) {
    reset()
  }
})

afterAll(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
  }
})

function service(name: string): ServiceDefinition<string[], string[]> {
  return {
    descriptor: {
      id: `${name}.v1`,
      moduleId: `src/main/local-modules/${name}.worker.ts`,
      version: 1,
      capabilities: ['pure']
    },
    input: z.array(z.string().max(16)),
    output: z.array(z.string()),
    outputLabel: `${name} result`,
    installed: (values) => [...values, `${name}:installed`]
  }
}

const alpha = service('alpha')
const beta = service('beta')

function router(options: { drainTimeoutMs?: number; startupTimeoutMs?: number } = {}) {
  const subject = createServiceRouter({ services: [alpha, beta], entryPath, ...options })
  resets.push(subject.reset)
  return subject
}

function artifact(
  { descriptor }: ServiceDefinition<string[], string[]>,
  body: string
): LocalModuleCompiledEntry {
  const hash = createHash('sha256').update(body).digest('hex')
  return {
    id: descriptor.moduleId,
    kind: 'worker',
    imports: [],
    exports: ['run'],
    digest: hash,
    hash,
    body
  }
}

function tagged(definition: ServiceDefinition<string[], string[]>, tag: string) {
  return artifact(definition, `exports.run = (values) => [...values, ${JSON.stringify(tag)}];`)
}

function gated(definition: ServiceDefinition<string[], string[]>, channel: BroadcastChannel) {
  return artifact(
    definition,
    `exports.run = async (values) => {
      const { BroadcastChannel } = process.getBuiltinModule('node:worker_threads');
      const gate = new BroadcastChannel(${JSON.stringify(channel.name)});
      const { promise, resolve } = Promise.withResolvers();
      gate.onmessage = resolve;
      gate.postMessage('entered');
      await promise;
      gate.close();
      return [...values, 'gated'];
    };`
  )
}

it('drains an in-flight request on its generation while the next request uses the replacement', async () => {
  const subject = router()
  const gate = new BroadcastChannel(randomUUID())
  try {
    const entered = once(gate, 'message')
    ;(await subject.stage([gated(alpha, gate)])).commit()
    const inFlight = subject.route(alpha, ['one'])
    await entered

    ;(await subject.stage([tagged(alpha, 'v2')])).commit()
    await expect(subject.route(alpha, ['two'])).resolves.toEqual(['two', 'v2'])

    gate.postMessage('release')
    await expect(inFlight).resolves.toEqual(['one', 'gated'])
  } finally {
    gate.postMessage('release')
    gate.close()
  }
})

it('discards a candidate that throws on load and keeps serving the active generation', async () => {
  const subject = router()
  ;(await subject.stage([tagged(alpha, 'good')])).commit()

  await expect(subject.stage([artifact(alpha, 'throw new Error("load failed");')])).rejects.toThrow(
    'load failed'
  )
  await expect(subject.route(alpha, [])).resolves.toEqual(['good'])
})

it('discards a candidate that never reports ready and keeps serving the active generation', async () => {
  const subject = router({ startupTimeoutMs: 200 })
  ;(await subject.stage([tagged(alpha, 'good')])).commit()

  await expect(subject.stage([artifact(alpha, 'while (true) {}')])).rejects.toThrow(
    'did not become ready'
  )
  await expect(subject.route(alpha, [])).resolves.toEqual(['good'])
})

it('keeps a discarded stage out of routing', async () => {
  const subject = router()
  ;(await subject.stage([tagged(alpha, 'staged')])).discard()
  expect(subject.route(alpha, ['x'])).toEqual(['x', 'alpha:installed'])
})

it('rejects payloads that violate the service schemas without replaying them', async () => {
  const subject = router()
  ;(await subject.stage([artifact(alpha, 'exports.run = () => [1];')])).commit()

  await expect(subject.route(alpha, [])).rejects.toThrow('invalid alpha result')
  expect(subject.route(alpha, ['again'])).toEqual(['again', 'alpha:installed'])
  await expect(subject.route(beta, ['x'.repeat(17)])).rejects.toThrow('invalid beta.v1 request')
})

it('returns to the installed implementation after reset', async () => {
  const subject = router()
  ;(await subject.stage([tagged(alpha, 'worker')])).commit()
  await expect(subject.route(alpha, [])).resolves.toEqual(['worker'])

  subject.reset()
  expect(subject.route(alpha, [])).toEqual(['alpha:installed'])
})

it('swaps two services independently', async () => {
  const subject = router()
  const gate = new BroadcastChannel(randomUUID())
  try {
    const betaV1 = gated(beta, gate)
    const entered = once(gate, 'message')
    ;(await subject.stage([tagged(alpha, 'a1'), betaV1])).commit()
    const betaInFlight = subject.route(beta, ['b'])
    await entered

    ;(await subject.stage([tagged(alpha, 'a2'), betaV1])).commit()
    await expect(subject.route(alpha, [])).resolves.toEqual(['a2'])
    gate.postMessage('release')
    await expect(betaInFlight).resolves.toEqual(['b', 'gated'])

    ;(await subject.stage([tagged(alpha, 'a2')])).commit()
    expect(subject.route(beta, [])).toEqual(['beta:installed'])
    await expect(subject.route(alpha, [])).resolves.toEqual(['a2'])
  } finally {
    gate.postMessage('release')
    gate.close()
  }
})

it('rejects a worker module that no installed service owns', async () => {
  const subject = router()
  const stray = { ...tagged(alpha, 'x'), id: 'src/main/local-modules/stray.worker.ts' }
  await expect(subject.stage([stray])).rejects.toThrow('incompatible or undeclared')
})

it('reports a service active only while a worker generation serves it', async () => {
  const subject = router()
  expect(subject.hasActive(alpha)).toBe(false)
  const staged = await subject.stage([tagged(alpha, 'one')])
  expect(subject.hasActive(alpha)).toBe(false)
  staged.commit()
  expect(subject.hasActive(alpha)).toBe(true)
  expect(subject.hasActive(beta)).toBe(false)
  subject.reset()
  expect(subject.hasActive(alpha)).toBe(false)
})

it('keeps every registered service active at once and replaces one while the rest stay up', async () => {
  const definitions = Array.from({ length: 8 }, (_, index) => service(`svc${index}`))
  const subject = createServiceRouter({ services: definitions, entryPath })
  resets.push(subject.reset)

  ;(await subject.stage(definitions.map((definition) => tagged(definition, 'v1')))).commit()
  for (const definition of definitions) {
    expect(subject.hasActive(definition)).toBe(true)
  }

  const [replaced, ...others] = definitions
  ;(
    await subject.stage([
      tagged(replaced, 'v2'),
      ...others.map((definition) => tagged(definition, 'v1'))
    ])
  ).commit()
  await expect(subject.route(replaced, [])).resolves.toEqual(['v2'])
  await expect(subject.route(others[0], [])).resolves.toEqual(['v1'])

  ;(await subject.stage([tagged(replaced, 'v3'), ...others.map((d) => tagged(d, 'v1'))])).commit()
  await expect(subject.route(replaced, [])).resolves.toEqual(['v3'])
})
