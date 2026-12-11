import type {
  AntigravityAccountEdit,
  AntigravityAccountState,
  AntigravityAccountTarget,
  AntigravityAccountUsageRefresh
} from '../../../shared/antigravity-account-types'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
  ANTIGRAVITY_TERMINAL_ACCOUNT_SETTINGS_CAPABILITY,
  ANTIGRAVITY_TERMINAL_AUTO_SWITCH_CAPABILITY
} from '../../../shared/account-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { assertRuntimeEnvironmentCapability, callRuntimeRpc } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { subscribeRuntimeRpc, type RuntimeRpcSubscriptionHandlers } from './runtime-rpc-subscribe'

export async function callAntigravityAccounts(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  action: 'List' | 'Inspect' | 'AddCurrent' | 'Select' | 'Remove',
  accountId?: string
): Promise<AntigravityAccountState> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
      'This execution host does not support native Antigravity Accounts yet. Update Quirky on that host.'
    )
  }
  const args =
    action === 'List' || action === 'Inspect' || action === 'AddCurrent'
      ? target
      : { target, accountId }
  const options = { timeoutMs: 20_000 }
  const operation = action === 'List' ? 'ListSaved' : action === 'Inspect' ? 'List' : action
  try {
    return await callRuntimeRpc(owner, `accounts.antigravity${operation}`, args, options)
  } catch (error) {
    if (
      action === 'List' &&
      error instanceof RuntimeRpcCallError &&
      error.code === 'method_not_found'
    ) {
      // Older hosts only read their native login through the list call.
      return callRuntimeRpc(owner, 'accounts.antigravityList', target, options)
    }
    throw error
  }
}

async function assertTerminalAccountSettingsHost(owner: RuntimeClientTarget): Promise<void> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_TERMINAL_ACCOUNT_SETTINGS_CAPABILITY,
      'This execution host does not support the new Antigravity account settings. Update Quirky on that host.'
    )
  }
}

export async function editAntigravityAccount(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  edit: AntigravityAccountEdit
): Promise<AntigravityAccountState> {
  await assertTerminalAccountSettingsHost(owner)
  return callRuntimeRpc(
    owner,
    'accounts.antigravityEdit',
    { target, accountId, edit },
    {
      timeoutMs: 20_000
    }
  )
}

export async function refreshAntigravityAccountUsage(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): Promise<AntigravityAccountUsageRefresh> {
  await assertTerminalAccountSettingsHost(owner)
  return callRuntimeRpc(owner, 'accounts.antigravityRefreshUsage', target, { timeoutMs: 55_000 })
}

export async function setAntigravityTerminalAutoSwitch(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  enabled: boolean
): Promise<{ enabled: boolean }> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_TERMINAL_AUTO_SWITCH_CAPABILITY,
      'Update Quirky on this execution host to enable automatic Antigravity switching.'
    )
  }
  return callRuntimeRpc(owner, 'accounts.antigravitySetTerminalAutoSwitch', { target, enabled })
}

async function assertChatSignInHost(owner: RuntimeClientTarget): Promise<void> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
      'This execution host does not support Antigravity chat sign-in yet. Update Quirky on that host.'
    )
  }
}

export async function callAntigravityChatSignIn<TResult>(
  owner: RuntimeClientTarget,
  action: 'Start' | 'Cancel' | 'Complete',
  params?: { flowId: string; callbackUrl?: string }
): Promise<TResult> {
  await assertChatSignInHost(owner)
  return callRuntimeRpc(owner, `accounts.antigravityChatSignIn${action}`, params, {
    timeoutMs: 20_000
  })
}

/** The host's sign-in status: a snapshot, then one frame per newer revision. */
export async function subscribeAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  handlers: RuntimeRpcSubscriptionHandlers
): Promise<{ unsubscribe: () => void }> {
  await assertChatSignInHost(owner)
  return subscribeRuntimeRpc(owner, 'accounts.antigravityChatSignInSubscribe', null, handlers)
}
