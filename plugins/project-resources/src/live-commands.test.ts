import type { CaptureRecord } from '@quirky/plugin-sdk'
import { PINNED_VIEW } from '@quirky/plugin-sdk/resource-views-fixtures'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  APP,
  entryOf,
  nextOperation,
  PAGE,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'

const { host, call, save } = prepareResourceCommands()

const NOW = 1790000000000
const RUN = { provider: 'quirky.pipelines', type: 'run-delivery', key: 'run_7f3a' }
const follow = (input: object = {}, caller = PAIRED) =>
  call('live.follow', { projectKey: APP, resource: RUN, ...input }, caller)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  host.liveResources.subscribe.mockResolvedValue({ status: 'subscribed', subscription: 'sub_1' })
  host.liveResources.next.mockResolvedValue({ status: 'waiting' })
})

it('takes one turn for a panel and gives it the subscription to go on with', async () => {
  const turn = { status: 'waiting', subscription: 'sub_1', at: NOW }
  expect(await follow()).toEqual({ ok: true, value: turn })
  expect(await follow({ subscription: 'sub_1' })).toEqual({ ok: true, value: turn })
  expect(host.liveResources.subscribe).toHaveBeenCalledExactlyOnceWith({
    projectKey: APP,
    resource: RUN
  })
  expect(host.liveResources.next).toHaveBeenLastCalledWith({
    projectKey: APP,
    subscription: 'sub_1',
    // A paired desktop gives up after 15 seconds.
    waitMs: 12_000
  })

  host.liveResources.next.mockRejectedValue(new Error('scope_denied'))
  await expect(follow()).rejects.toThrow('scope_denied')
  expect(host.liveResources.release).toHaveBeenCalledWith({
    projectKey: APP,
    subscription: 'sub_1'
  })
})

it('follows only what the plugin asked to read, in a project of the caller', async () => {
  for (const resource of [
    { ...RUN, type: 'run-cost' },
    { ...RUN, provider: 'lab.payroll' },
    { ...RUN, key: '../private' }
  ]) {
    for (const command of ['live.follow', 'live.read']) {
      expect(await call(command, { projectKey: APP, resource })).toMatchObject({
        code: 'invalid_argument'
      })
    }
  }
  await expect(follow({ projectKey: TWIN })).rejects.toThrow('scope_denied')
  host.approved = [TWIN]
  await expect(follow()).rejects.toThrow('scope_denied')
  expect(host.liveResources.subscribe).not.toHaveBeenCalled()
  expect(host.liveResources.open).not.toHaveBeenCalled()
})

async function pin(source: CaptureRecord) {
  const captureId = '00000000-0000-4000-8000-000000000001'
  host.captures.confirm.mockResolvedValue({
    status: 'ready',
    draft: {
      version: 1,
      captureId,
      projectKey: APP,
      suggestedProjectKey: APP,
      title: 'Saved',
      source,
      excerpt: null
    },
    handle: null
  })
  host.requests.send.mockResolvedValue({
    available: true,
    result: { state: 'found', title: 'Saved', revision: '1' }
  })
  const input = { captureId, title: 'Saved', purpose: null, visibility: 'people', keepText: false }
  return entryOf(
    await call('captures.save', {
      projectKey: APP,
      operationId: nextOperation(),
      addTo: null,
      ...input
    })
  ).entry.id
}

it('opens a pinned view by its saved reference, and nothing else', async () => {
  host.resourceViews.open.mockResolvedValue(PINNED_VIEW.removed)
  const id = await pin(PINNED_VIEW.pin)
  expect(await call('live.view', { projectKey: APP, id }, PAIRED)).toEqual({
    ok: true,
    value: { ...PINNED_VIEW.removed, at: NOW, expiresAt: NOW + 5 * 60_000 }
  })
  expect(host.resourceViews.open).toHaveBeenCalledExactlyOnceWith({
    projectKey: APP,
    view: PINNED_VIEW.reference
  })

  const issueView = await pin({ ...PINNED_VIEW.pin, pluginKey: 'quirky.issues' })
  const link = (await save(APP, PAGE)).entry.id
  for (const other of [issueView, link]) {
    expect(await call('live.view', { projectKey: APP, id: other })).toMatchObject({
      code: 'invalid_argument'
    })
  }
  expect(await call('live.view', { projectKey: TWIN, id })).toMatchObject({ code: 'not_found' })
  expect(host.resourceViews.open).toHaveBeenCalledOnce()
})
