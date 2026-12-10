import { useCallback } from 'react'
import type { SettingsNavGroup } from '@/lib/settings-navigation-types'
import { translate } from '@/i18n/i18n'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsNavigationModel } from './use-settings-navigation-model'
import {
  cancelPendingSettingsDeepLinkTargetWatch,
  getSettingsNavGroupDefinitionsForSearch
} from './settings-navigation-foundations'
import type { SettingsSearchResult } from './settings-search-results'

export function useSettingsNavigationActions(
  model: Pick<
    SettingsStoreModel,
    | 'activeSectionId'
    | 'setActiveSectionId'
    | 'setHighlightedSettingsTarget'
    | 'setPendingNavRequestTick'
    | 'setSettingsSearchQuery'
    | 'settingsSearchQuery'
  > &
    Partial<Pick<SettingsStoreModel, 'setGeneralSubPage'>>,
  interactions: SettingsInteractionController
) {
  const {
    activeSectionId,
    setActiveSectionId,
    setGeneralSubPage,
    setHighlightedSettingsTarget,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery
  } = model
  const {
    confirmDiscardSourceControlAiPromptChanges,
    contentScrollRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef
  } = interactions
  const scrollToSection = useCallback(
    async (sectionId: string): Promise<void> => {
      if (sectionId !== activeSectionId && !(await confirmDiscardSourceControlAiPromptChanges())) {
        return
      }
      const container = contentScrollRef.current
      if (container) {
        container.scrollTo({ top: 0 })
      }
      if (settingsSearchQuery.trim() !== '') {
        setSettingsSearchQuery('')
      }
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      cancelPendingSettingsDeepLinkTargetWatch(pendingScrollTargetWatchRef)
      setHighlightedSettingsTarget(null)
      setGeneralSubPage?.(null)
      setActiveSectionId(sectionId)
    },
    [
      activeSectionId,
      confirmDiscardSourceControlAiPromptChanges,
      contentScrollRef,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingScrollTargetWatchRef,
      setActiveSectionId,
      setGeneralSubPage,
      setHighlightedSettingsTarget,
      setSettingsSearchQuery,
      settingsSearchQuery
    ]
  )

  const openSettingsSearchResult = useCallback(
    async (result: SettingsSearchResult): Promise<void> => {
      const sectionId = result.section.id
      if (sectionId !== activeSectionId && !(await confirmDiscardSourceControlAiPromptChanges())) {
        return
      }
      setHighlightedSettingsTarget(null)
      pendingNavSectionRef.current = sectionId
      pendingScrollTargetRef.current = result.targetId
      setPendingNavRequestTick((tick) => tick + 1)
    },
    [
      activeSectionId,
      confirmDiscardSourceControlAiPromptChanges,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      setHighlightedSettingsTarget,
      setPendingNavRequestTick
    ]
  )

  const openComputerUseFromBrowser = useCallback(async () => {
    if (!(await confirmDiscardSourceControlAiPromptChanges())) {
      return
    }
    pendingNavSectionRef.current = 'computer-use'
    pendingScrollTargetRef.current = 'computer-use'
    if (settingsSearchQuery !== '') {
      setSettingsSearchQuery('')
      return
    }
    // Why: pending refs don't schedule a render; bump state to rerun the jump effect.
    setPendingNavRequestTick((tick) => tick + 1)
  }, [
    confirmDiscardSourceControlAiPromptChanges,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery
  ])

  return { scrollToSection, openSettingsSearchResult, openComputerUseFromBrowser }
}

export type SettingsNavigationActions = ReturnType<typeof useSettingsNavigationActions>

export function buildSettingsViewModel(
  model: SettingsStoreModel,
  navigation: SettingsNavigationModel
) {
  const generalNavSections = navigation.visibleNavSections.filter(
    (section) => !section.id.startsWith('repo-')
  )
  const generalNavGroupDefinitions = getSettingsNavGroupDefinitionsForSearch(
    navigation.visibleNavSections,
    model.settingsSearchQuery
  )
  const generalNavGroups: SettingsNavGroup[] = generalNavGroupDefinitions
    .map((group) => ({
      id: group.id,
      title: translate(group.titleKey, group.titleDefault),
      sections: generalNavSections.filter((section) => section.group === group.id)
    }))
    .filter((group) => group.sections.length > 0 || group.id === 'setup')
  const repoNavSections = navigation.visibleNavSections
    .filter((section) => section.id.startsWith('repo-'))
    .map((section) => {
      const repo = model.repos.find((entry) => entry.id === section.id.replace('repo-', ''))
      return {
        ...section,
        badgeColor: repo?.badgeColor,
        isRemote: !!repo?.connectionId,
        repoIcon: repo?.repoIcon,
        upstream: repo?.upstream
      }
    })
  const isSectionMounted = (sectionId: string): boolean =>
    navigation.neededSectionIds.has(sectionId)
  const isFocusedShortcutsPane =
    model.activeSectionId === 'shortcuts' && model.settingsSearchQuery.trim() === ''
  const isFocusedSetupGuidePane =
    model.activeSectionId === 'setup-guide' && model.settingsSearchQuery.trim() === ''

  return {
    generalNavGroups,
    repoNavSections,
    isSectionMounted,
    isFocusedShortcutsPane,
    isFocusedSetupGuidePane
  }
}

export type SettingsViewModel = ReturnType<typeof buildSettingsViewModel>
