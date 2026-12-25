import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({
  state: 'active',
  listeners: new Set<(state: string) => void>(),
  said: [] as string[]
}))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    AccessibilityInfo: {
      announceForAccessibility: (message: string) => phone.said.push(message)
    },
    AppState: {
      get currentState() {
        return phone.state
      },
      addEventListener: (_event: string, listener: (state: string) => void) => {
        phone.listeners.add(listener)
        return { remove: () => phone.listeners.delete(listener) }
      }
    }
  })
)

import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import {
  resourceViewOwnerHost,
  VIEW,
  VIEW_TITLE
} from '../../../src/shared/plugins/resource-view-owner-host.test-fixture'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { MobileSavedViewsPage } from './MobileSavedViewsPage'

const WORKSPACE = 'folder:alpha'

function pairedHost(capabilities = [PLUGIN_RESOURCE_VIEWS_CAPABILITY]) {
  const host = resourceViewOwnerHost()
  const client = rpcTestClient((method, params) =>
    rpcOk(method === 'status.get' ? { capabilities } : host.answer(method, params))
  )
  return { ...host, client }
}
/** Lets the host answer before going on. */
const settle = (step: () => void, ms = 0) =>
  act(async () => {
    step()
    await vi.advanceTimersByTimeAsync(ms)
  })
const later = () => settle(() => {}, 15_000)
async function openPage({ client }: ReturnType<typeof pairedHost>) {
  const page = await mountTreeAsync(
    <MobileSavedViewsPage
      client={client}
      connState="connected"
      workspace={WORKSPACE}
      onClose={() => {}}
    />
  )
  await settle(() => {})
  return page
}
const texts = (page: ReactTestRenderer) =>
  page.root
    .findAll((node) => String(node.type) === 'Text')
    .map(({ props }) => [props.children].flat().join(''))
const pressable = (page: ReactTestRenderer, text: string) =>
  page.root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.findAll(({ type, props }) => String(type) === 'Text' && props.children === text).length >
        0
  )[0]
const press = (page: ReactTestRenderer, text: string) =>
  settle(() => pressable(page, text)?.props.onPress())

beforeEach(() => {
  vi.useFakeTimers()
  phone.state = 'active'
  phone.said.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

it('saves a proposal the owner approved, follows its fields, and removes it', async () => {
  const host = pairedHost()
  const page = await openPage(host)
  expect(texts(page)).toContain('Waiting for your review · Run History')
  await press(page, VIEW_TITLE)
  expect(texts(page)).toEqual(
    expect.arrayContaining([
      '$1.20',
      '1 / 2',
      'Review',
      'quirky.pipelines · run-delivery · run_7f3a'
    ])
  )
  await press(page, 'Save view')
  expect(host.requested.at(-2)).toEqual({
    method: 'plugins.resourceViews.decide',
    params: { workspace: WORKSPACE, viewId: VIEW, token: 'review-1', decision: 'save' }
  })
  expect(phone.said).toEqual(['Saved for this project.'])

  await press(page, VIEW_TITLE)
  expect(texts(page)).toContain('$1.20')
  host.state.isRevoked = true
  await later()
  expect(texts(page)).not.toContain('$1.20')
  expect(texts(page)).toContain('Not permitted any more: cost.micros, cost.currency, cost.quality')

  await press(page, 'Remove view')
  expect(host.state.revision).toBe(1)
  await press(page, 'Remove view')
  expect(texts(page)).toContain('Removed. Its runs, chat and plugins are unchanged.')
  expect(texts(page)).not.toContain(VIEW_TITLE)
})

it('keeps nothing on screen while it can’t ask, and decides nothing about a changed proposal', async () => {
  const host = pairedHost()
  const page = await openPage(host)
  await press(page, VIEW_TITLE)
  host.state.token = 'review-2'
  await press(page, 'Save view')
  expect(host.state.revision).toBeNull()
  expect(texts(page).some((text) => text.startsWith('It changed since you opened it.'))).toBe(true)

  await settle(() => {
    phone.state = 'background'
    phone.listeners.forEach((listener) => listener('background'))
  })
  expect(texts(page)).not.toContain('$1.20')
  expect(texts(page)).not.toContain(VIEW_TITLE)
})

it('asks an older computer for nothing', async () => {
  const host = pairedHost([])
  const page = await openPage(host)
  expect(texts(page)).toContain('Update Quirky on the computer to use saved views.')
  expect(host.requested).toEqual([])
})
