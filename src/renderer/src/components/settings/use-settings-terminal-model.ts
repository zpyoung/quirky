import { useMemo } from 'react'
import type { Repo } from '../../../../shared/repo-types'
import { getRepoHostIdentity } from '../../store/slices/repo-host-identity'
import { getSettingsEntryHostSelection, getSettingsProjectHostRepo } from './settings-project-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsNavigationModel } from './use-settings-navigation-model'

export function useSettingsTerminalModel(
  model: SettingsStoreModel,
  navigation: SettingsNavigationModel
) {
  const runtimeTarget = model.settingsHostScope.target

  if ([...navigation.neededSectionIds].some((id) => !model.mountedSectionIds.has(id))) {
    // Why: record newly needed sections during render so panes don't wait for a follow-up Effect.
    model.setMountedSectionIds(navigation.neededSectionIds)
  }

  // Why: load hooks for the selected host's repo id, not the representative id (they differ for non-default hosts).
  const neededRepos = useMemo(() => {
    const reposByHostIdentity = new Map<string, Repo>()
    for (const settingsProject of model.settingsProjectList) {
      if (!navigation.neededSectionIds.has(`repo-${settingsProject.representativeRepoId}`)) {
        continue
      }
      const hostSelection = getSettingsEntryHostSelection(
        settingsProject,
        model.settingsProjectHostSelection,
        model.settingsProjectSetupSelection
      )
      const repo = getSettingsProjectHostRepo(
        settingsProject,
        model.repos,
        hostSelection.hostId,
        hostSelection.setupId
      )
      if (repo) {
        reposByHostIdentity.set(getRepoHostIdentity(repo), repo)
      }
    }
    return [...reposByHostIdentity.values()]
  }, [
    navigation.neededSectionIds,
    model.repos,
    model.settingsProjectHostSelection,
    model.settingsProjectList,
    model.settingsProjectSetupSelection
  ])

  return {
    runtimeTarget,
    neededRepos
  }
}

export type SettingsTerminalModel = ReturnType<typeof useSettingsTerminalModel>
