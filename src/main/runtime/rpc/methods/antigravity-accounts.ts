import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../rpc-caller-identity'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import {
  AntigravityAccountEditParams,
  AntigravityAccountMutationParams,
  AntigravityAccountTargetParams,
  AntigravityChatSignInCompleteParams,
  AntigravityChatSignInFlowParams,
  AntigravityTerminalAutoSwitchParams
} from '../../../../shared/rpc-contract/antigravity-accounts-params'
import { getAntigravityAccountService } from '../../../antigravity/native-account-host'
import { listAntigravityAccountsForClient } from '../../../antigravity/antigravity-account-client-listing'
import { usesAntigravityHostCredentialAuthority } from '../../../antigravity/native-credential-backend'
import { fetchAntigravityRateLimits } from '../../../rate-limits/antigravity-usage-fetcher'
import { resolveLoginShellEnvironment } from '../../../startup/login-shell-environment'
import { getAppEnvironment } from '../../../../shared/app-environment'
import {
  cancelAntigravityChatSignIn,
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIn
} from '../../../antigravity/antigravity-chat-sign-in'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { structuredAgentHostLaunchSources } from '../../structured-agent-launch-support'
import { stopStructuredAgentChats } from '../../structured-agent-chat-stop'

const chatSignInHost = (runtime: QuirkyRuntimeService) => ({
  launchSources: () => structuredAgentHostLaunchSources('antigravity', runtime),
  stopLiveChats: () => stopStructuredAgentChats('antigravity', 'Antigravity')
})

/** The caller a sign-in belongs to, as its transport proved it; one it can't name gets none. */
function signInOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign Antigravity in.')
  }
  return rpcCallerOperationKey(caller)
}

export const ANTIGRAVITY_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.antigravityList',
    permission: 'workspace',
    params: AntigravityAccountTargetParams,
    handler: (target, { clientKind }) =>
      listAntigravityAccountsForClient(getAntigravityAccountService(target), clientKind)
  }),
  defineMethod({
    name: 'accounts.antigravityListSaved',
    permission: 'workspace',
    params: AntigravityAccountTargetParams,
    handler: (target) => getAntigravityAccountService(target).listSavedAccounts()
  }),
  defineMethod({
    name: 'accounts.antigravityAddCurrent',
    permission: 'accounts-admin',
    params: AntigravityAccountTargetParams,
    handler: async (target) => getAntigravityAccountService(target).addCurrentAccount()
  }),
  defineMethod({
    name: 'accounts.antigravitySelect',
    permission: 'accounts-admin',
    params: AntigravityAccountMutationParams,
    handler: async ({ target, accountId }) =>
      getAntigravityAccountService(target).selectAccount(accountId)
  }),
  defineMethod({
    name: 'accounts.antigravityEdit',
    permission: 'accounts-admin',
    params: AntigravityAccountEditParams,
    handler: async ({ target, accountId, edit }) =>
      getAntigravityAccountService(target).editAccount(accountId, edit)
  }),
  defineMethod({
    name: 'accounts.antigravityRefreshUsage',
    permission: 'accounts-admin',
    params: AntigravityAccountTargetParams,
    handler: async (target, { runtime }) => {
      const service = getAntigravityAccountService(target)
      const settings = runtime.requireStore().getSettings()
      const env = await resolveLoginShellEnvironment()
      if (!usesAntigravityHostCredentialAuthority(env, getAppEnvironment().getPath('home'))) {
        throw new Error('The agy usage probe uses a different credential authority from Accounts.')
      }
      return service.refreshUsage(() =>
        fetchAntigravityRateLimits({
          force: true,
          resolveEnvironment: async () => env,
          networkProxySettings: settings
        })
      )
    }
  }),
  defineMethod({
    name: 'accounts.antigravityRemove',
    permission: 'accounts-admin',
    params: AntigravityAccountMutationParams,
    handler: async ({ target, accountId }) =>
      getAntigravityAccountService(target).removeAccount(accountId)
  }),
  defineMethod({
    name: 'accounts.antigravitySetTerminalAutoSwitch',
    permission: 'accounts-admin',
    params: AntigravityTerminalAutoSwitchParams,
    handler: async ({ target, enabled }) =>
      getAntigravityAccountService(target).setTerminalAutoSwitch(enabled)
  }),
  // The sign-in runs on this execution host, whichever client asks, as its chats do.
  defineMethod({
    name: 'accounts.antigravityChatSignInStart',
    permission: 'accounts-admin',
    params: null,
    handler: async (_, ctx) =>
      startAntigravityChatSignIn(
        {
          ...chatSignInHost(ctx.runtime),
          allowNativeSignIn: ctx.caller?.kind === 'desktop'
        },
        signInOwner(ctx)
      )
  }),
  // A full snapshot on subscribe, then one per revision, until the transport closes.
  defineStreamingMethod({
    name: 'accounts.antigravityChatSignInSubscribe',
    permission: 'accounts-admin',
    params: null,
    handler: async (_, ctx, emit) => {
      // A caller with no identity owns no flow, so it sees every flow as another client's.
      const owner = ctx.caller ? rpcCallerOperationKey(ctx.caller) : ''
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const subscriptionId = `antigravityChatSignIn:${ctx.connectionId ?? 'local'}${frame}`
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      dispose = subscribeAntigravityChatSignIn(() => emit(readAntigravityChatSignInStatus(owner)))
      emit(readAntigravityChatSignInStatus(owner))
    }
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInCancel',
    permission: 'accounts-admin',
    params: AntigravityChatSignInFlowParams,
    handler: async ({ flowId }, ctx) => cancelAntigravityChatSignIn(signInOwner(ctx), flowId)
  }),
  // The address a browser on another computer ended on, sent to the listener on this host.
  defineMethod({
    name: 'accounts.antigravityChatSignInComplete',
    permission: 'accounts-admin',
    params: AntigravityChatSignInCompleteParams,
    handler: async ({ flowId, callbackUrl }, ctx) =>
      completeAntigravityChatSignIn(signInOwner(ctx), flowId, callbackUrl)
  })
] as const
