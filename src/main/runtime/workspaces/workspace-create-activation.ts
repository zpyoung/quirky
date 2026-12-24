import type { RuntimeNavigationTarget } from '../../../shared/runtime-navigation'

type ActivateCreatedWorkspace = (
  repoId: string,
  worktreeId: string,
  providesInitialSurface: boolean
) => void

/** Shows a created workspace where `navigation` points; main has already started its terminals. */
export function createdWorkspaceActivation(
  notify: (
    repoId: string,
    worktreeId: string,
    setup: undefined,
    startup: undefined,
    defaultTabs: undefined,
    navigation: RuntimeNavigationTarget | undefined,
    providesInitialSurface: true | undefined
  ) => void,
  navigation?: RuntimeNavigationTarget
): ActivateCreatedWorkspace {
  return (repoId, worktreeId, providesInitialSurface) =>
    notify(
      repoId,
      worktreeId,
      undefined,
      undefined,
      undefined,
      navigation,
      providesInitialSurface || undefined
    )
}
