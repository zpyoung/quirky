import type { PersistedState } from '../../../shared/persisted-state-types'
import {
  createNewProfileNativeChatUpgradeTipAudience,
  parseNativeChatUpgradeTipAudience,
  type NativeChatUpgradeTipAudience
} from '../../../shared/native-chat-upgrade-tip-audience'
import { savedChatUiWithTerminalDefaultView } from '../applying-settings/terminal-settings-migrations'
import { STRUCTURED_AGENT_IDS } from '../../runtime/structured-agent-ids'

import type { StoreRuntimeState } from './store-runtime-state'

type LoadedCohortMigrationOperationsRuntime = Pick<StoreRuntimeState, 'loadNeedsSave'>

export class LoadedCohortMigrationOperations {
  constructor(private readonly runtime: LoadedCohortMigrationOperationsRuntime) {}

  migrateTabSwitchKeybindings(state: PersistedState, fileExistedOnLoad: boolean): PersistedState {
    const existing = state.settings?.tabSwitchKeybindingSeed
    if (existing === 'pending' || existing === 'done') {
      return state
    }
    // Why: mark dirty so the frozen cohort persists; else a fresh install re-reads as "existing" after its file lands.
    this.runtime.loadNeedsSave = true
    return {
      ...state,
      settings: {
        ...state.settings,
        // Existing installs pin old chords via a keybindings.json seed; fresh installs use the new registry defaults.
        tabSwitchKeybindingSeed: fileExistedOnLoad ? 'pending' : 'done'
      }
    }
  }

  /** Records once whether this profile is a new install; a profile saved before stays 'existing'. */
  captureMercuryInstallCohort(state: PersistedState, fileExistedOnLoad: boolean): PersistedState {
    const existing = state.settings?.mercuryInstallCohort
    if (existing === 'fresh' || existing === 'existing') {
      return state
    }
    // persisted now, so a fresh install never reads as 'existing' once its file lands, nor the reverse
    this.runtime.loadNeedsSave = true
    return {
      ...state,
      settings: {
        ...state.settings,
        mercuryInstallCohort: fileExistedOnLoad ? 'existing' : 'fresh'
      }
    }
  }

  /**
   * Carries a profile that had Chat UI on into a chat-first default, once. Reads the raw saved
   * profile because the retired key is stripped from the loaded settings.
   */
  migrateChatProviderDefaults(state: PersistedState, savedProfile: unknown): PersistedState {
    const savedSettings =
      isRecord(savedProfile) && isRecord(savedProfile.settings) ? savedProfile.settings : undefined
    const kept = isRecord(savedProfile)
      ? parseChatProviderUpgradeNotice(savedProfile.chatProviderUpgradeNotice)
      : undefined
    if (kept) {
      return { ...state, chatProviderUpgradeNotice: kept }
    }
    if (savedSettings?.experimentalNativeChat !== true) {
      return state
    }
    this.runtime.loadNeedsSave = true
    const savedDefault = savedSettings.defaultTuiAgent
    const defaultAgent = typeof savedDefault === 'string' ? savedDefault : null
    const providers = state.settings.nativeChatProviders
    const defaultOpensChat =
      !savedChatUiWithTerminalDefaultView(savedSettings) &&
      (savedDefault === undefined ||
        savedDefault === null ||
        (defaultAgent !== null &&
          STRUCTURED_AGENT_IDS.includes(defaultAgent) &&
          !providersSwitchedOff(providers, defaultAgent)))
    if (!defaultOpensChat) {
      return { ...state, chatProviderUpgradeNotice: 'default-unchanged' }
    }
    return {
      ...state,
      settings: {
        ...state.settings,
        defaultAgentOpensChat: true,
        ...(defaultAgent ? { newChatEngine: { agent: defaultAgent } } : {})
      },
      chatProviderUpgradeNotice: 'default-became-chat'
    }
  }

  /** Keeps the saved record, or decides it once from the profile as saved before this build ran. */
  captureNativeChatUpgradeTipAudience(savedProfile: unknown): NativeChatUpgradeTipAudience {
    const saved = isRecord(savedProfile) ? savedProfile.nativeChatUpgradeTipAudience : undefined
    const kept = saved === undefined ? null : parseNativeChatUpgradeTipAudience(saved)
    if (kept) {
      return kept
    }
    // Why: persist the decision now; a later settings-only write would leave a recaptured live switch.
    this.runtime.loadNeedsSave = true
    if (!isRecord(savedProfile)) {
      return createNewProfileNativeChatUpgradeTipAudience()
    }
    if (saved !== undefined) {
      // Why: fail closed; a damaged record must never be re-derived from today's Chat UI switch.
      return { version: 1, membership: 'excluded', basis: 'unreadable-record' }
    }
    const settings = isRecord(savedProfile.settings) ? savedProfile.settings : undefined
    const chatUi = settings?.experimentalNativeChat
    if (chatUi === true) {
      // Why: every build before the chat upgrade saved this key and the upgrade strips it, so
      // without it the opt-in may postdate the upgrade and cannot prove membership.
      if (!settings || !Object.hasOwn(settings, 'openAgentTabsInChatByDefault')) {
        return { version: 1, membership: 'excluded', basis: 'chat-ui-on-unproven' }
      }
      return {
        version: 1,
        membership: 'eligible',
        basis: savedChatUiWithTerminalDefaultView(settings)
          ? 'chat-ui-on-terminal-default'
          : 'chat-ui-on'
      }
    }
    return {
      version: 1,
      membership: 'excluded',
      basis: chatUi === false ? 'chat-ui-off' : 'chat-ui-unset'
    }
  }
}

function parseChatProviderUpgradeNotice(
  value: unknown
): PersistedState['chatProviderUpgradeNotice'] {
  return value === 'default-became-chat' || value === 'default-unchanged' || value === 'shown'
    ? value
    : undefined
}

function providersSwitchedOff(
  providers: Record<string, boolean | undefined> | undefined,
  agent: string
): boolean {
  return providers?.[agent] === false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
