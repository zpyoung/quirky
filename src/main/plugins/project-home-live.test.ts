import type { CaptureRecord } from '@quirky/plugin-sdk'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  PROJECT,
  RUN,
  STARTED_AT
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import {
  entryOf,
  nextOperation,
  prepareResourceCommands
} from '../../../plugins/project-resources/src/fixtures/command-caller'
import { resourceCommands } from '../../../plugins/project-resources/src/resource-commands'
import type { LivePin, Shown } from '../../../plugins/project-resources/src/ui/live-run'
import { RUN_COST_VIEW } from '../../packages/plugin-sdk/resource-views-fixtures'
import {
  liveResourceNextResult,
  liveResourceOpenResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { resourceViewMethods } from '../../shared/plugins/resource-views'
import {
  DESKTOP,
  livePipelineHost,
  OTHER_PROJECT,
  PIPELINES,
  pipelinesFor,
  shippedManifest
} from './live-pipeline-host.test-fixture'
import type { LiveResourceReader } from './live-resource-host.test-fixture'
import { LIVE_SUBSCRIPTION_LEASE_MS } from './plugin-live-resource-leases'
import type { ResourceViewOwner } from './resource-view-reviews'

const HISTORY = 'lab.run-history'
const HOME = 'quirky.project-resources'
/** Longer than one waiting call. */
const ONE_WAIT_MS = 15_000
const COST = '1200000'
const AGENT = { ...DESKTOP, kind: 'local-cli' as const, subject: 'local' }
const owner: ResourceViewOwner = { kind: 'desktop' }

const { host: saved, context } = prepareResourceCommands()
let live: ReturnType<typeof livePipelineHost>
let home: LiveResourceReader

type Panel = Awaited<ReturnType<typeof loadPanel>>
let panels: Panel[]

/** A panel's own copy of its code, which reaches the real worker commands as `caller`. */
async function loadPanel(caller: PluginInvocation) {
  const connection = { isUp: true }
  const answers: unknown[] = []
  const invoke = async (command: string, input: object) => {
    if (!connection.isUp) {
      throw new Error('unavailable')
    }
    const answer = await resourceCommands[command](
      workerContext(caller),
      structuredClone(input),
      () => {}
    )
    if (!connection.isUp) {
      throw new Error('unavailable')
    }
    answers.push(answer)
    return structuredClone(answer)
  }
  vi.resetModules()
  vi.doMock('@quirky/plugin-sdk/panel', () => ({ invoke }))
  const { createLiveRun } = await import('../../../plugins/project-resources/src/ui/live-run')
  const { createLiveView } = await import('../../../plugins/project-resources/src/ui/live-view')
  const shownBy = <V>(create: (changed: () => void) => LivePin<V>) => {
    const states: Shown<V>[] = []
    const pin = create(() => states.push(pin.shown()))
    pin.start(true)
    return { pin, states, shown: () => pin.shown() }
  }
  return {
    caller,
    connection,
    answers,
    openRun: (projectKey = PROJECT) =>
      shownBy((changed) =>
        createLiveRun({
          projectKey,
          resource: { provider: PIPELINES, type: 'run-delivery', key: RUN },
          changed
        })
      ),
    openView: (id: string) =>
      shownBy((changed) => createLiveView({ projectKey: PROJECT, id, changed }))
  }
}

/** The plugin's worker, with the real host behind everything that it reads live. */
function workerContext(caller: PluginInvocation) {
  const ask = (method: string, input: object) => home.call(method, input, caller)
  const opened = resourceViewMethods[2]
  return {
    ...context(caller),
    liveResources: {
      open: async (input: object) =>
        liveResourceOpenResult.parse(await ask('liveResources.open', input)),
      subscribe: async (input: object) =>
        liveResourceSubscribeResult.parse(await ask('liveResources.subscribe', input)),
      next: async (input: object) =>
        liveResourceNextResult.parse(await ask('liveResources.next', input)),
      release: async (input: object) => {
        await ask('liveResources.release', input)
        return null
      }
    },
    resourceViews: {
      open: async (input: object) => opened.result.parse(await ask(opened.name, input))
    }
  }
}

beforeEach(async () => {
  saved.approved = [PROJECT, OTHER_PROJECT]
  const phone = { kind: 'paired-device' as const, subject: 'phone', projectKeys: [PROJECT] }
  panels = [await loadPanel(DESKTOP), await loadPanel(DESKTOP), await loadPanel(phone)]
  vi.useFakeTimers({ now: STARTED_AT })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  live = livePipelineHost({ directory: saved.directory })
  home = live.host.install(shippedManifest('plugins/project-resources'), [PROJECT, OTHER_PROJECT])
})
afterEach(() => {
  live.recorded.store.close()
  vi.doUnmock('@quirky/plugin-sdk/panel')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const summaryOf = ({ view }: ReturnType<ReturnType<Panel['openRun']>['shown']>) =>
  view?.records.get('summary')
const upstreamReads = () => live.host.calls.length
const frameSchema = z.object({
  value: z.object({ frame: z.object({ kind: z.string(), reset: z.string().nullish() }) })
})
const framesOf = ({ answers }: Panel) =>
  answers.flatMap((answer) => frameSchema.safeParse(answer).data?.value.frame ?? [])

it('keeps two homes with the same run current from one shared read, and ends with the last one', async () => {
  const idleTimers = vi.getTimerCount()
  const [first, second] = [panels[0].openRun(), panels[1].openRun()]
  await vi.advanceTimersByTimeAsync(1_000)
  // The run and its checks. Pipelines keeps the costs from this plugin.
  expect(live.host.calls.map(({ request }) => request.type).toSorted()).toEqual([
    'run-status',
    'run-verification'
  ])
  expect(live.host.derivations).toHaveLength(1)
  for (const { shown } of [first, second]) {
    expect(shown()).toMatchObject({ phase: 'live', view: { coverage: { missing: ['cost'] } } })
    expect(summaryOf(shown())).toMatchObject({ delivery: 'running' })
  }

  first.pin.close()
  await vi.advanceTimersByTimeAsync(1_000)
  const before = upstreamReads()
  live.recorded.archive()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(upstreamReads()).toBeGreaterThan(before)
  expect(summaryOf(second.shown())).toMatchObject({ status: 'completed' })
  expect(first.shown().view).toBeNull()

  second.pin.close()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  const last = upstreamReads()
  live.recorded.update(() => {})
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(upstreamReads()).toBe(last)
  expect(vi.getTimerCount()).toBe(idleTimers)
})

it('starts over after a reload that told nobody, and after its position is gone', async () => {
  const idleTimers = vi.getTimerCount()
  const closedTab = panels[0].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  panels[0].connection.isUp = false
  closedTab.pin.close()

  const reloaded = panels[1].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(reloaded.shown().phase).toBe('live')
  expect(framesOf(panels[1])).toEqual([{ kind: 'snapshot', reset: null }])

  // Hidden long enough for the host to forget where it was.
  reloaded.pin.pause()
  await vi.advanceTimersByTimeAsync(LIVE_SUBSCRIPTION_LEASE_MS + ONE_WAIT_MS)
  const quiet = upstreamReads()
  live.recorded.archive()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(upstreamReads()).toBe(quiet)
  reloaded.pin.start(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(framesOf(panels[1]).at(-1)).toEqual({ kind: 'snapshot', reset: 'epoch_changed' })
  expect(reloaded.shown().phase).toBe('live')
  expect(summaryOf(reloaded.shown())).toMatchObject({ status: 'completed' })

  reloaded.pin.close()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(vi.getTimerCount()).toBe(idleTimers)
})

it('gives a viewer with other rights a read of its own, and only that viewer loses it', async () => {
  const [desktop, phone] = [panels[0].openRun(), panels[2].openRun()]
  await vi.advanceTimersByTimeAsync(1_000)
  expect(live.host.derivations).toHaveLength(2)
  expect(phone.shown().phase).toBe('live')

  const elsewhere = panels[2].openRun(OTHER_PROJECT)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(elsewhere.shown()).toMatchObject({ phase: 'unavailable', reason: 'revoked', view: null })
  expect(elsewhere.states.every(({ view }) => view === null)).toBe(true)

  panels[2].caller.projectKeys.length = 0
  live.recorded.archive()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(phone.shown()).toMatchObject({ phase: 'unavailable', reason: 'revoked', view: null })
  expect(desktop.shown().phase).toBe('live')
  expect(summaryOf(desktop.shown())).toMatchObject({ status: 'completed' })
})

it('never shows an older state as current after the connection drops', async () => {
  const run = panels[0].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  panels[0].connection.isUp = false
  live.recorded.archive()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(run.shown().phase).toBe('reconnecting')
  expect(summaryOf(run.shown())).toMatchObject({ delivery: 'running' })
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(run.shown()).toMatchObject({ phase: 'reconnecting', view: null })

  panels[0].connection.isUp = true
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(run.shown().phase).toBe('live')
  expect(summaryOf(run.shown())).toMatchObject({ status: 'completed' })
  run.pin.close()
})

it('reads a run one time when updates are off or the host has no room to follow it', async () => {
  const { pin, shown } = panels[0].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  pin.start(false)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(shown().phase).toBe('once')
  expect(summaryOf(shown())).toMatchObject({ delivery: 'running' })
  const quiet = upstreamReads()
  live.recorded.archive()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(upstreamReads()).toBe(quiet)
  expect(summaryOf(shown())).toMatchObject({ delivery: 'running' })

  pin.refresh(false)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(summaryOf(shown())).toMatchObject({ status: 'completed' })
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(shown()).toMatchObject({ phase: 'expired', view: null })
  pin.close()

  // Each run holds its own sources, so these fill what one plugin may follow.
  const names = Array.from({ length: 12 }, (_, index) => `run_${index}`)
  names.forEach((name) => live.recorded.add(name))
  for (const key of names) {
    const input = {
      projectKey: PROJECT,
      resource: { provider: PIPELINES, type: 'run-delivery', key }
    }
    await home.call('liveResources.subscribe', input, DESKTOP)
  }
  const late = panels[1].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(late.shown().phase).toBe('once')
  expect(summaryOf(late.shown())).toMatchObject({ status: 'completed' })
  late.pin.close()
})

it('shows nothing from a Pipelines version that it can’t read, and never guesses a state', async () => {
  const manifest = pipelinesFor({})
  const declared = z.object({ versions: z.array(z.looseObject({})) })
  live.installPipelines({
    ...manifest,
    contributes: {
      ...manifest.contributes,
      liveResources: manifest.contributes.liveResources.map((resource) =>
        resource.type === 'run-delivery'
          ? {
              ...resource,
              versions: declared.parse(resource).versions.map((v) => ({ ...v, schema: 2 }))
            }
          : resource
      )
    }
  })
  const run = panels[0].openRun()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(run.shown()).toMatchObject({
    phase: 'unavailable',
    reason: 'unsupported_version',
    view: null
  })
  expect(live.host.calls).toHaveLength(0)

  live.host.uninstall(PIPELINES)
  run.pin.refresh(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(run.shown()).toMatchObject({ phase: 'unavailable', view: null })
  run.pin.close()
})

/** Reading a view also reads its file, which takes real time. */
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 10_000 })
const readsSchema = z.looseObject({
  contributes: z.looseObject({ liveResourceReads: z.array(z.looseObject({})) })
})
/** Project Resources, if it asked for the costs as well. */
function homeWithCosts() {
  const manifest = readsSchema.parse(shippedManifest('plugins/project-resources'))
  const { liveResourceReads } = manifest.contributes
  const costs = { pluginKey: PIPELINES, type: 'run-cost', schemas: [1] }
  return {
    ...manifest,
    contributes: { ...manifest.contributes, liveResourceReads: [...liveResourceReads, costs] }
  }
}
/** Everything that Project Resources wrote. */
const storedText = () =>
  readdirSync(saved.directory)
    .filter((name) => name !== 'resource-views.json')
    .map((name) => readFileSync(join(saved.directory, name), 'latin1'))
    .join('')

/** Has the owner save a view of the run, and pins it the way a reviewed capture does. */
async function pinView() {
  const history = live.host.install(shippedManifest('examples/plugins/run-history'), [PROJECT])
  const [preview] = resourceViewMethods
  const definition = { ...RUN_COST_VIEW, sources: [{ ...RUN_COST_VIEW.sources[0], key: RUN }] }
  const proposed = preview.result.parse(
    await history.call(preview.name, { projectKey: PROJECT, definition }, AGENT)
  )
  const { viewId } = z.object({ viewId: z.string() }).parse(proposed)
  const { reviews } = live.host.workflows.liveResources.views
  const here = { projectKey: PROJECT }
  const review = await reviews.open(owner, here, { viewId, proposal: true })
  const { token } = z.object({ review: z.object({ token: z.string() }) }).parse(review).review
  await reviews.decide(owner, here, { viewId, token, decision: 'save' })

  const source: CaptureRecord = { kind: 'record', pluginKey: HISTORY, type: 'view', id: viewId }
  const captureId = '00000000-0000-4000-8000-000000000001'
  saved.captures.confirm.mockResolvedValue({
    status: 'ready',
    draft: {
      version: 1,
      captureId,
      projectKey: PROJECT,
      suggestedProjectKey: PROJECT,
      title: definition.title,
      source,
      excerpt: null
    },
    handle: null
  })
  saved.requests.send.mockResolvedValue({
    available: true,
    result: { state: 'found', title: definition.title, revision: '1' }
  })
  const reply = await resourceCommands['captures.save'](
    context(DESKTOP),
    {
      projectKey: PROJECT,
      operationId: nextOperation(),
      captureId,
      title: definition.title,
      purpose: 'Watch the cutover',
      visibility: 'people',
      keepText: false,
      addTo: null
    },
    () => {}
  )
  const { entry } = entryOf(reply)
  return {
    entry,
    remove: () => reviews.change(owner, here, { viewId, revision: 1 }),
    entryNow: async () =>
      z
        .object({ value: z.object({ items: z.array(z.unknown()) }) })
        .parse(
          await resourceCommands['resources.list'](
            context(DESKTOP),
            { projectKey: PROJECT, only: entry.id },
            () => {}
          )
        ).value.items[0]
  }
}

it('keeps a pinned view current, drops a denied field and keeps the note when the view goes', async () => {
  live.recorded.usage(COST, 1)
  live.installPipelines(pipelinesFor({ 'run-cost': [HISTORY, HOME] }))
  home = live.host.install(homeWithCosts(), [PROJECT])
  const { entry, remove, entryNow } = await pinView()
  const view = panels[0].openView(entry.id)
  await eventually(() => expect(view.shown().phase).toBe('live'))
  expect(JSON.stringify(view.shown().view)).toContain(COST)

  live.recorded.archive()
  await eventually(() =>
    expect(view.shown().view?.sources[0]?.records[0]?.value).toMatchObject({
      progress: { done: 2, total: 2 }
    })
  )

  // As shipped, Pipelines keeps the costs from this plugin.
  live.installPipelines(shippedManifest('plugins/pipelines'))
  await eventually(() =>
    expect(view.shown().view?.sources[0]?.withheld).toEqual([
      'cost.micros',
      'cost.currency',
      'cost.quality'
    ])
  )
  expect(JSON.stringify(view.shown().view)).not.toContain(COST)

  await remove()
  view.pin.refresh(true)
  await eventually(() =>
    expect(view.shown()).toMatchObject({ phase: 'unavailable', reason: 'view_missing', view: null })
  )
  expect(view.shown().followed).toEqual([])
  expect(entry.guidance).toMatchObject({ description: 'Watch the cutover' })
  expect(await entryNow()).toEqual(entry)
  expect(storedText()).toContain('Watch the cutover')
  expect(storedText()).not.toMatch(new RegExp(`${COST}|run-delivery|${RUN}`))
  view.pin.close()
})
