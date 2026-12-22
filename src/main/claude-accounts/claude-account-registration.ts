import { randomUUID } from 'node:crypto'
import type {
  ClaudeAccountSignIn,
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest
} from '../../shared/managed-account-types'
import { claudeStateFile, readClaudeFolderLogin } from './claude-account-folder'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from './claude-account-selection'
import type { ClaudeCommandConfig } from './claude-command-process'
import { findDuplicateClaudeAccount } from './claude-duplicate-account'

export const CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE =
  'Claude has not finished signing in to this account yet. Finish the sign-in in the terminal, then try again.'
const CLAUDE_LOGIN_WITHOUT_ACCOUNT_MESSAGE =
  'Claude login completed, but Quirky could not resolve the account email.'

/**
 * Sign-in runs `claude auth login` against the account's own folder: hidden from Settings, in
 * the user's terminal from the CLI. A folder becomes an account only once it holds a login
 * (superset U/profiles.ts:132,178), so an abandoned sign-in never shows as a row.
 */
export class ClaudeAccountRegistration {
  constructor(
    private readonly deps: {
      store: ClaudeAccountStore
      rateLimits: ClaudeAccountUsage
      runtimeAuth: ClaudeAccountRuntime
      selection: ClaudeAccountSelection
    }
  ) {}

  /** A new folder, or a saved account's own folder when `accountId` is given. */
  async begin(request: ClaudeSignInRequest): Promise<ClaudeAccountSignIn> {
    const { accountId, folder } = await this.prepare(request)
    return { accountId, configDir: folder.configDir, runtime: 'host' }
  }

  /** Runs `login` into the account's folder, then saves it; a failed new folder is deleted. */
  async signIn(
    request: ClaudeSignInRequest,
    login: (folder: ClaudeCommandConfig) => Promise<void>
  ): Promise<ClaudeRateLimitAccountsState> {
    const { accountId, folder } = await this.prepare(request)
    const signIn = { accountId }
    try {
      await login({ configDir: folder.readPath })
      return await this.finish(signIn, CLAUDE_LOGIN_WITHOUT_ACCOUNT_MESSAGE)
    } catch (error) {
      // Why caught: the sign-in's own failure is what the user needs to see.
      await this.cancel(signIn).catch((cleanupError: unknown) =>
        console.warn(
          '[claude-accounts] Could not delete an unfinished sign-in folder:',
          cleanupError
        )
      )
      throw error
    }
  }

  private async prepare(request: ClaudeSignInRequest) {
    const saved = request.accountId ? this.deps.selection.requireAccount(request.accountId) : null
    const accountId = saved?.id ?? randomUUID()
    const folder = await this.deps.runtimeAuth.prepareAccountFolder(accountId)
    return { accountId, folder }
  }

  async cancel(signIn: Omit<ClaudeAccountSignIn, 'configDir'>): Promise<void> {
    if (!this.deps.selection.findAccount(signIn.accountId)) {
      await this.deps.runtimeAuth.removeAccountFolder(signIn.accountId)
    }
  }

  async finish(
    signIn: Omit<ClaudeAccountSignIn, 'configDir'>,
    notSignedInMessage = CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE
  ): Promise<ClaudeRateLimitAccountsState> {
    const { store, rateLimits, runtimeAuth, selection } = this.deps
    const saved = selection.findAccount(signIn.accountId)
    // Why set up again: onboarding is merged only into a state file the login just created.
    const folder = await runtimeAuth.prepareAccountFolder(signIn.accountId)
    const login = readClaudeFolderLogin(claudeStateFile(folder.readPath))
    if (!login) {
      throw new Error(notSignedInMessage)
    }
    const accounts = store.getSettings().claudeManagedAccounts
    const scope = { managedAuthRuntime: 'host' } as const
    if (
      !saved &&
      // A folder's current login can differ from its saved identity, just as in the account list.
      findDuplicateClaudeAccount(selection.list().accounts, {
        email: login.email,
        organizationUuid: login.organizationUuid,
        ...scope
      })
    ) {
      await runtimeAuth.removeAccountFolder(signIn.accountId)
      throw new Error('This Claude account is already added.')
    }
    const now = Date.now()
    selection.saveSettings({
      claudeManagedAccounts: [
        ...accounts.filter((entry) => entry.id !== signIn.accountId),
        {
          ...(saved?.displayName ? { displayName: saved.displayName } : {}),
          ...(saved?.displayOrder !== undefined ? { displayOrder: saved.displayOrder } : {}),
          id: signIn.accountId,
          email: login.email,
          organizationUuid: login.organizationUuid,
          organizationName: login.organizationName,
          managedAuthPath: folder.readPath,
          ...scope,
          authMethod: 'subscription-oauth',
          createdAt: saved?.createdAt ?? now,
          updatedAt: now,
          lastAuthenticatedAt: now
        }
      ]
    })
    rateLimits.evictInactiveClaudeCache(signIn.accountId)
    // Why publish: a selected account's terminals follow its folder only once it exists.
    await runtimeAuth.syncForCurrentSelection()
    selection.refreshUsage(undefined)
    return selection.list()
  }
}
