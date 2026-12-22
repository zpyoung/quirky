import type { GlobalSettings } from '../../../../shared/global-settings-types'

export const LOCAL_DISMISS_STORAGE_KEY = 'quirky.linearTicketsSkill.setupDismissed.host'

export type LinearAgentSkillPromptSettings = Pick<GlobalSettings, 'activeRuntimeEnvironmentId'>

export function getLinearPromptSetupCheckIdentity(args: {
  remote: boolean
  activeRuntimeEnvironmentId?: string | null
}): string {
  return JSON.stringify({
    remote: args.remote,
    activeRuntimeEnvironmentId: args.activeRuntimeEnvironmentId ?? null
  })
}

export function readLocalDismissed(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  return localStorage.getItem(LOCAL_DISMISS_STORAGE_KEY) === '1'
}
