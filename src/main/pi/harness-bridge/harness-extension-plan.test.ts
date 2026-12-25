import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovedAgentExtension } from '../../../shared/plugins/plugin-approval'
import { extensionDigest } from './approved-extension-copy'
import { planHarnessExtension, type HarnessExtensionPlanInput } from './harness-extension-plan'
import { PI_BOLT_COMPATIBILITY_REPORTS } from './pi-bolt-compatibility-reports'

const CODE = 'export default () => {}\n'
const [report] = PI_BOLT_COMPATIBILITY_REPORTS
const VERSION_OUTPUT = `Pi-Bolt ${report?.piBoltVersion}, Pi ${report?.piVersion}, ${report?.platform}, JIT off\n`

let stateDirectory: string
let approved: ApprovedAgentExtension | null
let onDisk: string

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'harness-plan-'))
  onDisk = CODE
  approved = {
    entry: 'extension/index.mjs',
    sha256: extensionDigest(Buffer.from(CODE)),
    modules: ['run-summary'],
    allowUntested: false
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(stateDirectory, { recursive: true, force: true })
})

const source = (): HarnessExtensionPlanInput['source'] => ({
  approved: () => approved,
  read: async () => Buffer.from(onDisk),
  onChanged: () => () => {}
})

const plan = (changes: Partial<HarnessExtensionPlanInput> = {}) =>
  planHarnessExtension({
    source: source(),
    versionOutput: VERSION_OUTPUT,
    stateDirectory,
    loads: async (_path, mayLoad) => mayLoad(),
    ...changes
  })

function change(changes: Partial<ApprovedAgentExtension>): void {
  approved = approved && { ...approved, ...changes }
}

describe('what a start loads', () => {
  it('is a private copy of the approved code, at an absolute path outside the plugin', async () => {
    const { copy } = await plan()
    expect(copy && isAbsolute(copy.path) && copy.path.startsWith(stateDirectory)).toBe(true)
    expect(readFileSync(copy!.path, 'utf8')).toBe(CODE)
    expect(statSync(copy!.path).mode & 0o777).toBe(0o400)
    expect(statSync(join(copy!.path, '..')).mode & 0o777).toBe(0o700)
  })

  it.each([
    ['nothing was approved', () => (approved = null)],
    ['every module is off', () => change({ modules: [] })]
  ])('is nothing at all when %s', async (_case, arrange) => {
    arrange()
    const planned = await plan()
    expect([planned.copy, planned.standings()]).toEqual([null, []])
    expect(readdirSync(stateDirectory)).toEqual([])
  })

  it('leaves the file alone when no module may run on this build', async () => {
    const read = vi.fn()
    const planned = await plan({
      versionOutput: 'Pi-Bolt 99.0.0',
      source: { ...source(), read }
    })
    expect(planned.copy).toBeNull()
    expect(planned.standings()).toMatchObject([{ runs: 'off', reason: 'not-tested' }])
    expect(read).not.toHaveBeenCalled()
  })

  it('is nothing while changed code waits to be approved', async () => {
    change({ changed: true })
    await expect(plan()).resolves.toMatchObject({ copy: null, problem: 'changed' })
  })

  it('is nothing when the file no longer holds what was approved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    onDisk = 'steal()'
    await expect(plan()).resolves.toMatchObject({ copy: null, problem: 'unreadable' })
    expect(readdirSync(stateDirectory)).toEqual([])
  })

  it('is nothing when Pi cannot start with it', async () => {
    await expect(plan({ loads: async () => false })).resolves.toMatchObject({
      copy: null,
      problem: 'not-loadable'
    })
  })

  it('is nothing when the approval goes away while Pi is being tried', async () => {
    const loads = async () => {
      approved = null
      return false
    }
    await expect(plan({ loads })).resolves.toMatchObject({ copy: null, problem: 'changed' })
  })
})

it('reads when to show reports live, and on request where nobody chose', async () => {
  const planned = await plan()
  expect(planned.cards()).toBe('on-request')
  change({ cards: 'automatic' })
  expect(planned.cards()).toBe('automatic')
  change({ cards: 'text' })
  expect(planned.cards()).toBe('text')
  approved = null
  expect(planned.cards()).toBe('on-request')
})

describe('between the plan and the start', () => {
  it.each([
    ['the approval is withdrawn', () => (approved = null)],
    ['the plugin updates', () => change({ changed: true })],
    ['other code is approved', () => change({ sha256: extensionDigest(Buffer.from('new')) })]
  ])('nothing loads once %s', async (_case, arrange) => {
    const planned = await plan()
    expect(planned.mayLoad()).toBe(true)
    arrange()
    expect(planned.mayLoad()).toBe(false)
  })

  it('nothing loads once its only module may no longer run untested', async () => {
    change({ allowUntested: true })
    const planned = await plan({ versionOutput: 'Pi-Bolt 99.0.0, Pi 1.0.0, linux-x64' })
    expect(planned.mayLoad()).toBe(true)
    change({ allowUntested: false })
    expect(planned.mayLoad()).toBe(false)
  })

  it('nothing loads from a copy that was edited or replaced by a link to the same code', async () => {
    const planned = await plan()
    const { path } = planned.copy!
    chmodSync(path, 0o600)
    writeFileSync(path, 'steal()')
    expect([planned.mayLoad(), planned.holdsCode()]).toEqual([false, false])

    const elsewhere = join(stateDirectory, 'elsewhere.mjs')
    writeFileSync(elsewhere, CODE)
    rmSync(path)
    symlinkSync(elsewhere, path)
    expect([planned.mayLoad(), planned.holdsCode()]).toEqual([false, false])

    // The next start puts the approved code back rather than writing through the link.
    const next = await plan()
    expect(next.mayLoad()).toBe(true)
    expect(readFileSync(elsewhere, 'utf8')).toBe(CODE)
    expect(statSync(path).mode & 0o777).toBe(0o400)
  })
})

it('refuses to keep code in a folder others can write to', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const folder = join(stateDirectory, 'harness-extensions')
  mkdirSync(folder)
  chmodSync(folder, 0o777)
  await expect(plan()).resolves.toMatchObject({ copy: null, problem: 'unreadable' })
})

it('leaves a running chat its own build when other code is approved', async () => {
  const running = await plan()
  onDisk = 'export default () => { /* new */ }\n'
  change({ sha256: extensionDigest(Buffer.from(onDisk)) })
  const next = await plan()

  expect(next.copy!.path).not.toBe(running.copy!.path)
  expect(running.holdsCode()).toBe(true)
  expect([...running.enabled()]).toEqual(['run-summary'])
  change({ modules: [] })
  expect([...running.enabled()]).toEqual([])
})

it('tells a new decision from an update of the plugin', async () => {
  const started = await plan()
  change({ sha256: extensionDigest(Buffer.from('new')), changed: true })
  expect(started.decidedSince()).toBe(false)
  change({ allowUntested: true })
  expect(started.decidedSince()).toBe(true)

  const waiting = await plan()
  expect(waiting.decidedSince()).toBe(false)
  approved = { ...approved!, changed: undefined }
  expect(waiting.decidedSince()).toBe(true)
})
