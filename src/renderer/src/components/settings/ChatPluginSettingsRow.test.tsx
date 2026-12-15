// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChatReleaseApi,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import { CHAT_BUNDLED_RELEASE_VERSION } from '../chat/chat-release-version'
import { ChatPluginSettingsRow } from './ChatPluginSettingsRow'

const registry = vi.hoisted(() => ({
  api: null as ChatReleaseApi | null,
  rendered: 'bundled' as 'bundled' | { releaseId: string; version: string }
}))

vi.mock('../chat-plugin/chat-view-registry', () => ({
  readChatReleaseApi: () => registry.api,
  useChatViewSelection: () => ({ kind: 'view', module: {}, release: registry.rendered })
}))

const release = (releaseId: string, version: string) => ({
  releaseId,
  version,
  url: `quirky-chat-release://release/${releaseId}/index.mjs`,
  styles: [],
  requires: {}
})

function status(overrides: Partial<ChatReleaseStatus> = {}): ChatReleaseStatus {
  return {
    effective: null,
    avatarOverride: null,
    candidate: null,
    trial: null,
    previous: null,
    rollbackTarget: null,
    lastFailure: null,
    updateSource: 'none',
    checking: false,
    updateError: null,
    recoveryMode: false,
    ...overrides
  }
}

function makeApi(initial: ChatReleaseStatus): {
  api: ChatReleaseApi
  push: (next: ChatReleaseStatus) => void
} {
  let listener: (next: ChatReleaseStatus) => void = () => {}
  const api: ChatReleaseApi = {
    getStatus: vi.fn(async () => initial),
    checkForUpdate: vi.fn(async () => initial),
    installFromFile: vi.fn(async () => initial),
    beginTrial: vi.fn(async () => initial),
    confirmTrial: vi.fn(async () => initial),
    reportFailure: vi.fn(async () => initial),
    rollBack: vi.fn(async () => initial),
    recoverWindow: vi.fn(async () => {}),
    setAvatarOverride: vi.fn(async () => initial),
    onChanged: (next) => {
      listener = next
      return () => {
        listener = () => {}
      }
    }
  }
  return { api, push: (next) => listener(next) }
}

let container: HTMLDivElement
let root: Root
const updateSettings = vi.fn(async () => {})

async function renderRow(chatPluginEnabled?: boolean): Promise<void> {
  await act(async () => {
    root.render(
      <ChatPluginSettingsRow settings={{ chatPluginEnabled }} updateSettings={updateSettings} />
    )
  })
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.body.querySelectorAll('button')).find((node) =>
    node.textContent?.includes(label)
  )
  if (!found) {
    throw new Error(`no button "${label}"`)
  }
  return found
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  registry.api = null
  registry.rendered = 'bundled'
  updateSettings.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

describe('ChatPluginSettingsRow', () => {
  it('shows identity, bundled version and the switch without the preload bridge', async () => {
    await renderRow()
    const text = container.textContent ?? ''
    expect(text).toContain('Quirky Chat')
    expect(text).toContain('Official')
    expect(text).toContain('Bundled')
    expect(text).toContain(CHAT_BUNDLED_RELEASE_VERSION)
    expect(text).toContain('Enabled for desktop tabs and Avatar.')
    expect(container.querySelector('button:not([role="switch"])')).toBeNull()
    expect(container.querySelector('#settings-chat-plugin')).not.toBeNull()
  })

  it('writes chatPluginEnabled from the switch and shows the disabled scope', async () => {
    await renderRow(false)
    expect(container.textContent).toContain('Disabled. Conversations keep running on their hosts.')
    await act(async () => {
      container.querySelector<HTMLElement>('[role="switch"]')?.click()
    })
    expect(updateSettings).toHaveBeenCalledWith({ chatPluginEnabled: true })
  })

  it('shows an installed release without the Bundled badge', async () => {
    registry.api = makeApi(status({ effective: release('r2', '1.2.0') })).api
    await renderRow()
    expect(container.textContent).toContain('1.2.0')
    expect(container.textContent).not.toContain('Bundled')
  })

  it('offers a check when a feed is configured and reports an up-to-date result', async () => {
    const { api } = makeApi(status({ updateSource: 'configured' }))
    registry.api = api
    await renderRow()
    await act(async () => button('Check for updates').click())
    expect(api.checkForUpdate).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Chat is up to date.')
  })

  it('does not claim the release is up to date after a rollback', async () => {
    const { api } = makeApi(status({ rollbackTarget: 'bundled' }))
    registry.api = api
    await renderRow()
    await act(async () => button(`Roll back to ${CHAT_BUNDLED_RELEASE_VERSION}`).click())
    expect(container.textContent).not.toContain('Chat is up to date.')
  })

  it('shows the failure when the initial status request fails and keeps the switch usable', async () => {
    const { api, push } = makeApi(status())
    api.getStatus = vi.fn(async () => {
      throw new Error('ipc down')
    })
    registry.api = api
    await renderRow()
    expect(container.textContent).toContain('Couldn’t update Chat: ipc down')
    await act(async () => {
      container.querySelector<HTMLElement>('[role="switch"]')?.click()
    })
    expect(updateSettings).toHaveBeenCalledWith({ chatPluginEnabled: false })
    await act(async () => push(status()))
    expect(container.textContent).not.toContain('ipc down')
  })

  it('hides the check action when no feed is configured', async () => {
    registry.api = makeApi(status()).api
    await renderRow()
    expect(container.textContent).not.toContain('Check for updates')
  })

  it('shows the waiting copy for a candidate without a fake update action', async () => {
    registry.api = makeApi(status({ candidate: release('r2', '1.2.0') })).api
    await renderRow()
    expect(container.textContent).not.toContain('Update to 1.2.0')
    expect(container.textContent).toContain(
      'Chat 1.2.0 installs when running turns and open questions settle.'
    )
  })

  it('shows the verifying copy while the previous release stays active', async () => {
    registry.api = makeApi(status({ trial: { releaseId: 'r2', version: '1.2.0' } })).api
    await renderRow()
    expect(container.textContent).toContain('Verifying the Chat update…')
    expect(container.textContent).toContain(`Chat ${CHAT_BUNDLED_RELEASE_VERSION} remains active.`)
  })

  it('follows live status pushes', async () => {
    const { api, push } = makeApi(status())
    registry.api = api
    await renderRow()
    await act(async () => push(status({ effective: release('r3', '1.3.0') })))
    expect(container.textContent).toContain('1.3.0')
  })

  it('rolls back through the API', async () => {
    const { api } = makeApi(status({ rollbackTarget: 'bundled' }))
    registry.api = api
    await renderRow()
    await act(async () => button(`Roll back to ${CHAT_BUNDLED_RELEASE_VERSION}`).click())
    expect(api.rollBack).toHaveBeenCalledOnce()
  })

  it('shows an update failure reported by the service', async () => {
    registry.api = makeApi(status({ updateError: 'feed unreachable' })).api
    await renderRow()
    expect(container.textContent).toContain('Couldn’t update Chat: feed unreachable')
  })

  it('reloads the window from the recovery dialog when the window still runs the failed release', async () => {
    const failed = { releaseId: 'r2', version: '1.2.0' }
    registry.rendered = failed
    const { api } = makeApi(
      status({
        lastFailure: { release: failed, reason: 'render-error', at: '2026-12-15T00:00:00Z' }
      })
    )
    registry.api = api
    await renderRow()
    expect(container.textContent).toContain('Chat 1.2.0 didn’t start cleanly.')
    await act(async () => button(`Reload with Chat ${CHAT_BUNDLED_RELEASE_VERSION}`).click())
    const confirm = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
      (node) => node.textContent?.includes('Reload with Chat')
    )
    await act(async () => confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(api.recoverWindow).toHaveBeenCalledOnce()
  })

  it('hides the error once the window no longer runs the failed release', async () => {
    const failed = { releaseId: 'r2', version: '1.2.0' }
    registry.api = makeApi(
      status({
        lastFailure: { release: failed, reason: 'render-error', at: '2026-12-15T00:00:00Z' }
      })
    ).api
    await renderRow()
    expect(container.textContent).not.toContain('didn’t start cleanly')
  })
})
