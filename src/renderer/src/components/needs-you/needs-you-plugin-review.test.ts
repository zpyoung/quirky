// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { PLUGIN_CONSENT_SOURCE_KIND } from '../../../../shared/avatar/avatar-hold-keys'
import { needsYouItemView } from '../../../../shared/needs-you/needs-you-types'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import { goToNeedsYouSource } from './needs-you-navigation'
import { goToLabelFor } from './needs-you-presentation'

const initialState = useAppStore.getState()
const entry: NeedsYouEntry = {
  key: 'local:review',
  host: { hostKey: 'local', environmentId: null, label: 'This computer' },
  legacyAsk: null,
  item: needsYouItemView({
    id: 'itm_review',
    hostId: 'local',
    remoteItemId: null,
    kind: 'approval',
    source: { kind: PLUGIN_CONSENT_SOURCE_KIND, id: 'quirky.issues' },
    originalText: 'Issues is paused until you review its update',
    floor: 'approval',
    blocked: true,
    informational: false,
    holdKey: 'plugin-approval:local:quirky.issues:host:consent%3Aupdated',
    directNotice: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: 1,
    updatedAt: 1
  })
}

afterEach(() => {
  useAppStore.setState(initialState, true)
  usePluginApprovalRequest.setState({ request: null, consentPluginKey: null })
})

describe('plugin review from Needs you', () => {
  it('opens the existing consent review without offering a blind approval', () => {
    expect(entry.item.answerShape).toBe('none')
    expect(goToLabelFor(entry.item)).toBe('Review plugin update')
    expect(goToNeedsYouSource(entry)).toBe(true)
    expect(useAppStore.getState().activeView).toBe('settings')
    expect(useAppStore.getState().settingsNavigationTarget).toEqual({
      pane: 'plugins',
      repoId: null,
      sectionId: 'plugins'
    })
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBe('quirky.issues')
  })

  it('never opens local plugin consent for a review belonging to another host', () => {
    expect(
      goToNeedsYouSource({
        ...entry,
        host: { hostKey: 'runtime:server', environmentId: 'server', label: 'Server' }
      })
    ).toBe(false)
    expect(useAppStore.getState().activeView).not.toBe('settings')
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBeNull()
  })
})
