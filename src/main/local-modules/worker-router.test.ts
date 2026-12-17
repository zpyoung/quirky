import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BroadcastChannel } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  LOCAL_MODULE_FONT_WORKER_ID,
  type LocalModuleCompiledEntry
} from '../../shared/local-modules/artifacts'
import { createWorkerRouter } from './worker-router'

const resets: (() => void)[] = []
let directory: string | undefined
let entryPath: string

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-font-worker-test-'))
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

function router(drainTimeoutMs = 10_000) {
  const subject = createWorkerRouter({ entryPath, drainTimeoutMs })
  resets.push(subject.resetWorkers)
  return subject
}

function artifact(body: string): LocalModuleCompiledEntry {
  const hash = createHash('sha256').update(body).digest('hex')
  return {
    id: LOCAL_MODULE_FONT_WORKER_ID,
    kind: 'worker',
    imports: [],
    exports: ['run'],
    digest: hash,
    hash,
    body
  }
}

function gatedWorker(channel: BroadcastChannel): LocalModuleCompiledEntry {
  return artifact(`exports.run = async (values) => {
    const { BroadcastChannel } = process.getBuiltinModule('node:worker_threads');
    const gate = new BroadcastChannel(${JSON.stringify(channel.name)});
    const { promise, resolve } = Promise.withResolvers();
    gate.onmessage = resolve;
    gate.postMessage('entered');
    await promise;
    gate.close();
    return [...values, 'Old'];
  };`)
}

it('routes new requests to the replacement while old calls finish on their generation', async () => {
  const subject = router()
  const gate = new BroadcastChannel(randomUUID())
  try {
    const entered = once(gate, 'message')
    const original = await subject.stageWorkers([gatedWorker(gate)])
    original.commit()
    const pending = subject.routeFontList(['Request'])
    await entered

    const replacement = await subject.stageWorkers([artifact('exports.run = () => ["New"];')])
    replacement.commit()
    await expect(subject.routeFontList(['Request'])).resolves.toEqual(['New'])

    gate.postMessage('release')
    await expect(pending).resolves.toEqual(['Request', 'Old'])

    const detached = await subject.stageWorkers([])
    detached.commit()
    expect(subject.routeFontList([' Zebra ', '.Hidden', '', 'Alpha', 'Alpha'])).toEqual([
      'Alpha',
      'Zebra'
    ])
  } finally {
    gate.postMessage('release')
    gate.close()
  }
})

it('rejects old work at the drain deadline without replaying it or dropping the replacement', async () => {
  const subject = router(25)
  const gate = new BroadcastChannel(randomUUID())
  try {
    const entered = once(gate, 'message')
    const original = await subject.stageWorkers([gatedWorker(gate)])
    original.commit()
    const pending = subject.routeFontList(['Old request'])
    await entered

    const replacement = await subject.stageWorkers([artifact('exports.run = (input) => input;')])
    replacement.commit()
    await expect(pending).rejects.toThrow('drain deadline')
    await expect(subject.routeFontList(['New request'])).resolves.toEqual(['New request'])
  } finally {
    gate.close()
  }
})

it('rejects a crashed generation without replay and restores installed logic for new calls', async () => {
  const subject = router()
  const failure = vi.fn()
  subject.setWorkerFailureHandler(failure)
  const broken = artifact('exports.run = () => process.exit(7);')
  const staged = await subject.stageWorkers([broken])
  staged.commit()

  await expect(subject.routeFontList([' Crash request '])).rejects.toThrow('exited (7)')
  expect(failure).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ moduleId: LOCAL_MODULE_FONT_WORKER_ID }),
    broken.hash
  )
  expect(subject.routeFontList([' Next request '])).toEqual(['Next request'])
})

it('rejects a forged artifact before changing the active implementation', async () => {
  const subject = router()
  const good = artifact('exports.run = () => ["Good"];')
  const staged = await subject.stageWorkers([good])
  staged.commit()

  await expect(
    subject.stageWorkers([{ ...good, body: 'exports.run = () => ["Forged"];' }])
  ).rejects.toThrow('hash mismatch')
  await expect(subject.routeFontList([])).resolves.toEqual(['Good'])
})

it('failed replacement preparation keeps the active worker for in-flight and new calls without replay', async () => {
  const subject = router()
  const gate = new BroadcastChannel(randomUUID())
  let entries = 0
  gate.onmessage = (event) => {
    if (event.data === 'entered') {
      entries += 1
    }
  }
  try {
    const entered = once(gate, 'message')
    const original = await subject.stageWorkers([gatedWorker(gate)])
    original.commit()
    const pending = subject.routeFontList(['Request'])
    await entered

    await expect(subject.stageWorkers([artifact('process.exit(7);')])).rejects.toThrow('exited (7)')
    expect(entries).toBe(1)

    const nextEntered = once(gate, 'message')
    const next = subject.routeFontList(['Next'])
    await nextEntered
    expect(entries).toBe(2)

    gate.postMessage('release')
    await expect(pending).resolves.toEqual(['Request', 'Old'])
    await expect(next).resolves.toEqual(['Next', 'Old'])
    expect(entries).toBe(2)
  } finally {
    gate.postMessage('release')
    gate.close()
  }
})

it('rejects sparse results instead of exposing missing values to settings', async () => {
  const subject = router()
  const staged = await subject.stageWorkers([artifact('exports.run = () => new Array(1);')])
  staged.commit()

  await expect(subject.routeFontList([])).rejects.toThrow('invalid font list')
  expect(subject.routeFontList([' Installed '])).toEqual(['Installed'])
})
