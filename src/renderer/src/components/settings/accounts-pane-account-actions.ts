import type { Dispatch, SetStateAction } from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { FeatureInteractionId } from '../../../../shared/feature-interaction-catalog'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../shared/managed-account-types'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  markLiveCodexSessionsForRestart,
  resolveCodexRestartPromptAccountLabel
} from '@/lib/codex-session-restart'
import { getProviderAccountActiveId } from './provider-account-active-id'
import type {
  ClaudeAccountAction,
  ClaudeAccountActionRunner,
  CodexAccountAction,
  CodexAccountActionRunner
} from './accounts-pane-types'
import {
  getClaudeAccountErrorDescription,
  getCodexAccountErrorDescription,
  isClaudeAccountCancellation,
  isCodexAccountCancellation
} from './accounts-pane-action-errors'
import { getClaudeAccountLabel } from '@/lib/claude-account-label'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/claude-account-switch-sessions'

type CodexActionContext = {
  settings: GlobalSettings
  /** Host whose roster the action writes. */
  accountOwner: RuntimeClientTarget
  isRemoteAccountScope: boolean
  codexAccounts: CodexRateLimitAccountsState
  setCodexAccounts: Dispatch<SetStateAction<CodexRateLimitAccountsState>>
  setCodexAccountsLoaded: Dispatch<SetStateAction<boolean>>
  setCodexAction: Dispatch<SetStateAction<CodexAccountAction>>
  fetchSettings: () => Promise<void>
  recordFeatureInteraction: (featureId: FeatureInteractionId) => void
  /** False once the pane shows a different account owner than this action targeted. */
  isCurrentAccountOwner: () => boolean
}

export function createCodexAccountActionRunner(
  context: CodexActionContext
): CodexAccountActionRunner {
  const {
    accountOwner,
    codexAccounts,
    fetchSettings,
    isCurrentAccountOwner,
    isRemoteAccountScope,
    recordFeatureInteraction,
    setCodexAccounts,
    setCodexAccountsLoaded,
    setCodexAction
  } = context
  const syncCodexAccounts = async (next: CodexRateLimitAccountsState): Promise<void> => {
    // Why: only the roster is the shown owner's; the toast and follow-up still describe this action.
    if (isCurrentAccountOwner()) {
      setCodexAccounts(next)
      setCodexAccountsLoaded(true)
    }
    // Why: remote mutations never change local GlobalSettings account fields.
    if (!isRemoteAccountScope) {
      await fetchSettings()
    }
  }

  return async (action, operation): Promise<void> => {
    const previousActiveAccountId = getProviderAccountActiveId(codexAccounts)
    setCodexAction(action)
    try {
      const next = await operation()
      await syncCodexAccounts(next)
      if (action.startsWith('presentation:')) {
        return
      }
      recordFeatureInteraction('codex-account-switching')
      const nextActiveAccountId = getProviderAccountActiveId(next)
      const shouldPromptRestart =
        action === 'adding' ||
        (action.startsWith('select:') && previousActiveAccountId !== nextActiveAccountId) ||
        (action.startsWith('reauth:') &&
          nextActiveAccountId !== null &&
          action === `reauth:${nextActiveAccountId}`) ||
        (action.startsWith('remove:') && previousActiveAccountId !== nextActiveAccountId)
      if (shouldPromptRestart) {
        void markLiveCodexSessionsForRestart({
          previousAccountLabel: resolveCodexRestartPromptAccountLabel(
            codexAccounts.accounts,
            previousActiveAccountId
          ),
          nextAccountLabel: resolveCodexRestartPromptAccountLabel(
            next.accounts,
            nextActiveAccountId
          ),
          // Why: two accounts can share an email, so the labels alone cannot
          // tell the store whether this switch lands back on the launch account.
          previousAccountId: previousActiveAccountId ?? null,
          nextAccountId: nextActiveAccountId ?? null,
          owner: accountOwner,
          target: { runtime: 'host' }
        })
      }
    } catch (error) {
      // Why: cancelling — from the Cancel button, or by asking for a new login
      // that supersedes this one — is the user's own doing, not a failure.
      if (isCodexAccountCancellation(error)) {
        return
      }
      toast.error(
        translate(
          'auto.components.settings.AccountsPane.5bf8764953',
          'Codex account update failed.'
        ),
        {
          description: getCodexAccountErrorDescription(error)
        }
      )
    } finally {
      setCodexAction('idle')
    }
  }
}

type ClaudeActionContext = {
  /** Host whose roster the action writes. */
  accountOwner: RuntimeClientTarget
  isRemoteAccountScope: boolean
  claudeAccounts: ClaudeRateLimitAccountsState
  setClaudeAccounts: Dispatch<SetStateAction<ClaudeRateLimitAccountsState>>
  setClaudeAction: Dispatch<SetStateAction<ClaudeAccountAction>>
  fetchSettings: () => Promise<void>
  recordFeatureInteraction: (featureId: FeatureInteractionId) => void
  /** False once the pane shows a different account owner than this action targeted. */
  isCurrentAccountOwner: () => boolean
}

export function createClaudeAccountActionRunner(
  context: ClaudeActionContext
): ClaudeAccountActionRunner {
  const {
    accountOwner,
    claudeAccounts,
    fetchSettings,
    isCurrentAccountOwner,
    isRemoteAccountScope,
    recordFeatureInteraction,
    setClaudeAccounts,
    setClaudeAction
  } = context
  const syncClaudeAccounts = async (next: ClaudeRateLimitAccountsState): Promise<void> => {
    if (isCurrentAccountOwner()) {
      setClaudeAccounts(next)
    }
    if (!isRemoteAccountScope) {
      await fetchSettings()
    }
  }

  return async (action, operation): Promise<void> => {
    const previousActiveAccountId = getProviderAccountActiveId(claudeAccounts)
    setClaudeAction(action)
    try {
      const next = await operation()
      await syncClaudeAccounts(next)
      if (action.startsWith('presentation:')) {
        return
      }
      recordFeatureInteraction('claude-account-switching')
      const nextActiveAccountId = getProviderAccountActiveId(next)
      const switched = previousActiveAccountId !== nextActiveAccountId
      const showUpdatedToast = (): void => {
        toast.info(
          translate('auto.components.settings.AccountsPane.f921d32606', 'Claude account updated.'),
          {
            description: switched
              ? translate(
                  'accounts.claude.nextLaunch',
                  '{{value0}} → {{value1}}. The next Claude you start uses it. Running sessions keep their account.',
                  {
                    value0: getClaudeAccountLabel(claudeAccounts, previousActiveAccountId),
                    value1: getClaudeAccountLabel(next, nextActiveAccountId)
                  }
                )
              : translate(
                  'accounts.claude.added',
                  'Account added. Select it to use it for the next Claude you start.'
                )
          }
        )
      }
      if (switched) {
        // Why: the restart dialog and confirmation already name the new account.
        void handleRunningClaudeSessionsAfterSwitch({
          owner: accountOwner,
          target: { runtime: 'host' },
          before: { state: claudeAccounts, accountId: previousActiveAccountId },
          after: { state: next, accountId: nextActiveAccountId }
        }).then((outcome) => {
          if (outcome === 'show-confirmation') {
            showUpdatedToast()
          }
        })
      } else if (action === 'adding') {
        showUpdatedToast()
      }
    } catch (error) {
      if (isClaudeAccountCancellation(error)) {
        return
      }
      toast.error(
        translate(
          'auto.components.settings.AccountsPane.2743cdc0af',
          'Claude account update failed.'
        ),
        {
          description: getClaudeAccountErrorDescription(error)
        }
      )
    } finally {
      setClaudeAction('idle')
    }
  }
}
