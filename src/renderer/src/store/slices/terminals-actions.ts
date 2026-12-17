import { isDecorativeAgentTitleFrameChange } from '../../../../shared/agent-decorative-title-signature'
import { sameAiVaultSessionTitle } from '../../../../shared/ai-vault-session-title'
import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph'
import { classifyTitleActivity } from '@/lib/pane-agent-evidence'
import {
  applyGeneratedTabTitleUpdates,
  applyTerminalTabTitleUpdates
} from './terminal-tab-title-batch'
import {
  adoptTerminalTabOwnerMetadataOnlyBuckets,
  getTerminalTabOwnerWorktreeId
} from './terminal-tab-owner-index'
import { getTabIdFromPaneKey } from '../terminals/terminal-pty-identities'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../terminals/terminal-state'

/** Installed collaborators; the store stays with the owner so revisions never fork it. */
export type TerminalPresentationOwner = {
  set: TerminalStoreSet
  get: TerminalStoreGet
}

type Bind<K extends keyof TerminalSlice> = TerminalSlice[K] extends (...args: infer A) => infer R
  ? (owner: TerminalPresentationOwner, lease: LocalModuleActionLease, ...args: A) => R
  : never

type Actions = {
  [
    K in
      | 'updateTabTitle'
      | 'updateTabTitles'
      | 'setAiVaultTabTitle'
      | 'setGeneratedTabTitleFromAgentPrompt'
      | 'setGeneratedTabTitlesFromAgentPrompts'
      | 'clearTabLaunchAgent'
      | 'setRuntimePaneTitle'
      | 'clearRuntimePaneTitle'
  ]: Bind<K>
}

const actions: Actions = {
  updateTabTitle: (owner, _lease, tabId, title) => {
    owner.set((state) => {
      const result = applyTerminalTabTitleUpdates(state, [{ tabId, title }])
      if (result.runtimeGraphChanged) {
        scheduleRuntimeGraphSync()
      }
      return result.patch ?? state
    })
  },
  updateTabTitles: (owner, _lease, updates) => {
    if (updates.length === 0) {
      return
    }
    owner.set((state) => {
      const result = applyTerminalTabTitleUpdates(state, updates)
      if (result.runtimeGraphChanged) {
        scheduleRuntimeGraphSync()
      }
      return result.patch ?? state
    })
  },
  setAiVaultTabTitle: (owner, _lease, tabId, aiVaultTitle) => {
    owner.set((s) => {
      const ownerWorktreeId = getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
      if (!ownerWorktreeId) {
        return s
      }
      const tabs = s.tabsByWorktree[ownerWorktreeId] ?? []
      const current = tabs.find((tab) => tab.id === tabId)
      if (!current || sameAiVaultSessionTitle(current.aiVaultTitle, aiVaultTitle)) {
        return s
      }
      const ownerTabs = tabs.map((tab) => (tab.id === tabId ? { ...tab, aiVaultTitle } : tab))
      const nextTabsByWorktree = { ...s.tabsByWorktree, [ownerWorktreeId]: ownerTabs }
      const unifiedTabs = s.unifiedTabsByWorktree[ownerWorktreeId] ?? []
      const nextUnifiedTabs = unifiedTabs.map((tab) =>
        tab.contentType === 'terminal' && tab.entityId === tabId ? { ...tab, aiVaultTitle } : tab
      )
      adoptTerminalTabOwnerMetadataOnlyBuckets(s.tabsByWorktree, nextTabsByWorktree, [
        ownerWorktreeId
      ])
      scheduleRuntimeGraphSync()
      return {
        tabsByWorktree: nextTabsByWorktree,
        unifiedTabsByWorktree: {
          ...s.unifiedTabsByWorktree,
          [ownerWorktreeId]: nextUnifiedTabs
        }
      }
    })
  },
  setGeneratedTabTitleFromAgentPrompt: (owner, _lease, paneKey, prompt, options) => {
    // Why: setAgentStatus is high-frequency; skip derive/set unless the feature is on and this tab still needs a (re)generated title.
    const state = owner.get()
    const tabId = getTabIdFromPaneKey(paneKey)
    if (!tabId || prompt.length === 0 || state.settings?.tabAutoGenerateTitle !== true) {
      return
    }
    const ownerWorktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
    if (!ownerWorktreeId) {
      return
    }
    const tabs = state.tabsByWorktree[ownerWorktreeId] ?? []
    const currentTab = tabs.find((tab) => tab.id === tabId)
    if (!currentTab || currentTab.customTitle?.trim() || currentTab.quickCommandLabel?.trim()) {
      return
    }
    const existingGeneratedTitle = currentTab.generatedTitle?.trim()
    if (existingGeneratedTitle && options?.replaceExistingGeneratedTitle !== true) {
      return
    }
    owner.set((latestState) => {
      const result = applyGeneratedTabTitleUpdates(latestState, [{ paneKey, prompt, options }])
      if (result.runtimeGraphChanged) {
        scheduleRuntimeGraphSync()
      }
      return result.patch ?? latestState
    })
  },
  setGeneratedTabTitlesFromAgentPrompts: (owner, _lease, updates) => {
    if (updates.length === 0) {
      return
    }
    owner.set((state) => {
      const result = applyGeneratedTabTitleUpdates(state, updates)
      if (result.runtimeGraphChanged) {
        scheduleRuntimeGraphSync()
      }
      return result.patch ?? state
    })
  },
  clearTabLaunchAgent: (owner, _lease, tabId) => {
    owner.set((s) => {
      const ownerWorktreeId = getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
      if (!ownerWorktreeId) {
        return s
      }
      const tabs = s.tabsByWorktree[ownerWorktreeId] ?? []
      const tabIndex = tabs.findIndex((t) => t.id === tabId)
      const currentTab = tabs[tabIndex]
      if (!currentTab?.launchAgent) {
        return s
      }
      const { launchAgent: _launchAgent, ...tabWithoutLaunchAgent } = currentTab
      void _launchAgent
      const nextTabs = [...tabs]
      nextTabs[tabIndex] = tabWithoutLaunchAgent
      scheduleRuntimeGraphSync()
      return { tabsByWorktree: { ...s.tabsByWorktree, [ownerWorktreeId]: nextTabs } }
    })
  },
  setRuntimePaneTitle: (owner, _lease, tabId, paneId, title) => {
    owner.set((s) => {
      const currentByPane = s.runtimePaneTitlesByTabId[tabId] ?? {}
      const prevTitle = currentByPane[paneId]
      if (prevTitle === title) {
        return s
      }
      if (prevTitle && isDecorativeAgentTitleFrameChange(prevTitle, title)) {
        return s
      }
      // Why: re-sort hookless title changes only when their activity classification changes.
      const classificationChanged =
        classifyTitleActivity(prevTitle ?? '') !== classifyTitleActivity(title)
      // Why: skip active-worktree remount side effects and orphaned panes.
      const ownerWorktreeId = classificationChanged
        ? getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
        : null
      const isActive = ownerWorktreeId !== null && ownerWorktreeId === s.activeWorktreeId
      const shouldBump = classificationChanged && ownerWorktreeId !== null && !isActive
      return {
        runtimePaneTitlesByTabId: {
          ...s.runtimePaneTitlesByTabId,
          [tabId]: { ...currentByPane, [paneId]: title }
        },
        ...(shouldBump ? { sortEpoch: s.sortEpoch + 1 } : {})
      }
    })
  },
  clearRuntimePaneTitle: (owner, _lease, tabId, paneId) => {
    owner.set((s) => {
      const currentByPane = s.runtimePaneTitlesByTabId[tabId]
      if (!currentByPane || !(paneId in currentByPane)) {
        return s
      }
      const prevTitle = currentByPane[paneId]
      const nextByPane = { ...currentByPane }
      delete nextByPane[paneId]
      const next = { ...s.runtimePaneTitlesByTabId }
      if (Object.keys(nextByPane).length > 0) {
        next[tabId] = nextByPane
      } else {
        delete next[tabId]
      }
      // Why: clearing a classified title changes the smart-sort title-heuristic verdict, so it needs a re-sort. See setRuntimePaneTitle.
      const hadClassification = classifyTitleActivity(prevTitle ?? '') !== null
      // Why: same active-worktree gate as setRuntimePaneTitle — click-driven teardown clears must not re-rank the sidebar; skip when owner is missing (orphaned).
      const ownerWorktreeId = hadClassification
        ? getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
        : null
      const isActive = ownerWorktreeId !== null && ownerWorktreeId === s.activeWorktreeId
      const shouldBump = hadClassification && ownerWorktreeId !== null && !isActive
      return {
        runtimePaneTitlesByTabId: next,
        ...(shouldBump ? { sortEpoch: s.sortEpoch + 1 } : {})
      }
    })
  }
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // the installed owner keeps the store; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible terminal action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}
