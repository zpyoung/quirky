import { expect, it, vi } from 'vitest'
import { liveResourceHost } from '../../../plugins/live-resource-host.test-fixture'
import { eraseRpcMethods, type RpcContext } from '../core'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import { resourceViewMethods } from './plugins-resource-views'

const PROJECT = 'project:p1'
const PARAMS = {
  'plugins.resourceViews.list': {},
  'plugins.resourceViews.open': { viewId: 'view_1' },
  'plugins.resourceViews.decide': { viewId: 'view_1', token: 'a.b', decision: 'save' },
  'plugins.resourceViews.change': { viewId: 'view_1', revision: 1 }
}

function reviewCalls() {
  const { workflows } = liveResourceHost()
  const { reviews } = workflows.liveResources.views
  const owners: unknown[] = []
  const reach = async (owner: unknown) => {
    owners.push(owner)
    throw new Error('reached')
  }
  vi.spyOn(reviews, 'list').mockImplementation(reach)
  vi.spyOn(reviews, 'open').mockImplementation(reach)
  vi.spyOn(reviews, 'decide').mockImplementation(reach)
  vi.spyOn(reviews, 'change').mockImplementation(reach)
  const methods = resourceViewMethods(() => ({ whenReady: async () => {}, workflows }))
  return { owners, methods: eraseRpcMethods([...methods]) }
}
const runtime = new QuirkyRuntimeService()
const pairedAccess = { credentialRevision: 3, isCurrent: () => true }

it.each(Object.entries(PARAMS))('lets only the owner reach %s', async (name, params) => {
  const { owners, methods } = reviewCalls()
  const method = methods.find((candidate) => candidate.name === name)
  const ask = async (context: Omit<RpcContext, 'runtime'>) =>
    method?.handler(method.params?.parse({ projectKey: PROJECT, ...params }), {
      runtime,
      ...context
    })
  // `quirky` in a terminal or a chat is where an agent would try to approve its own view.
  for (const context of [
    {},
    { caller: { kind: 'local-cli' } },
    { caller: { kind: 'avatar', sessionId: 'a' } },
    { caller: { kind: 'paired-device', deviceId: 'phone' } },
    { caller: { kind: 'desktop' }, pairedDeviceId: 'phone' }
  ] as const) {
    await expect(ask(context)).rejects.toThrow('scope_denied')
  }
  expect(owners).toEqual([])

  await expect(ask({ caller: { kind: 'desktop' } })).rejects.toThrow('reached')
  await expect(
    ask({ caller: { kind: 'paired-device', deviceId: 'phone' }, pairedAccess })
  ).rejects.toThrow('reached')
  expect(owners).toEqual([
    { kind: 'desktop' },
    { kind: 'paired', device: { deviceId: 'phone', ...pairedAccess } }
  ])
})
