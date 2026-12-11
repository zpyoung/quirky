import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentLaunchReader } from '../runtime/structured-agent-launch-composition'
import type { AiVaultConversationCopy } from '../../shared/ai-vault-resume-preparation'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import {
  isCodexAppServerUnsupportedError,
  runCodexAppServerSession,
  type CodexAppServerRpc
} from './codex-app-server-session'
import type { CodexStructuredLaunch } from './codex-structured-session-state'
import { codexStructuredPermissionPolicy } from './codex-structured-permission-policy'
import { CodexForkPostureError, confirmCodexForkPosture } from './codex-fork-posture'

export const CODEX_CONVERSATION_COPY_TIMEOUT_MS = 60_000

export type CodexConversationCopyDeps = {
  readLaunch: StructuredAgentLaunchReader<CodexStructuredLaunch>
  runSession?: typeof runCodexAppServerSession
}

type CopyInput = Parameters<NonNullable<StructuredAgentSessionAdapter['copyConversation']>>[0]
type DeleteInput = Parameters<
  NonNullable<StructuredAgentSessionAdapter['deleteConversationCopy']>
>[0]

class CodexCopyAccountMismatchError extends Error {
  constructor() {
    super('Select the account this chat uses before copying its conversation.')
  }
}

/** Runs `body` on a short-lived app-server of the chat's own launch (binary, args, cwd, env) under
 *  the chat's Codex home, refusing when the chat's account is no longer the one selected. */
async function onCopyAppServer<T>(
  deps: CodexConversationCopyDeps,
  input: Pick<CopyInput, 'identity' | 'accountHome'>,
  options: { timeoutMs: number; signal: AbortSignal },
  body: (rpc: CodexAppServerRpc, launch: CodexStructuredLaunch, codexHome: string) => Promise<T>
): Promise<T> {
  const { signal } = options
  signal.throwIfAborted()
  const home = input.accountHome
  const launch = await waitForPromiseWithSignal(deps.readLaunch(input.identity), signal)
  if (
    !isLegacyAgentSessionAccountHome(home) ||
    home.variable !== 'CODEX_HOME' ||
    launch.codexHome !== home.path
  ) {
    throw new CodexCopyAccountMismatchError()
  }
  signal.throwIfAborted()
  return (deps.runSession ?? runCodexAppServerSession)(
    {
      command: launch.command,
      args: launch.args,
      cwd: launch.cwd,
      cliPath: launch.command,
      env: { ...launch.env, CODEX_HOME: home.path },
      envToDelete: launch.envToDelete,
      timeoutMs: options.timeoutMs,
      signal,
      // Thread load can start plugin and MCP children that would outlive a root-only stop.
      treeKillOnFinish: true
    },
    (rpc) => body(rpc, launch, home.path)
  )
}

function copySignal(options: { timeoutMs?: number; signal?: AbortSignal }) {
  const timeoutMs = options.timeoutMs ?? CODEX_CONVERSATION_COPY_TIMEOUT_MS
  const timeout = AbortSignal.timeout(timeoutMs)
  return {
    timeoutMs,
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  }
}

/**
 * Forks Codex thread `providerSessionId` into a new thread Codex saves under the chat's own Codex
 * home, through a short-lived app-server of its own, and answers the new thread. The original
 * thread, and any app-server the chat runs, are left alone.
 */
export async function copyCodexConversation(
  deps: CodexConversationCopyDeps,
  input: CopyInput,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<AiVaultConversationCopy> {
  try {
    const bounds = copySignal(options)
    const ceiling = input.codexForkPermissionMode === 'auto' ? 'auto' : 'ask'
    const { receipt, codexHome } = await onCopyAppServer(
      deps,
      input,
      bounds,
      async (rpc, launch, codexHome) => {
        if (launch.permissionPolicy?.sandbox === 'read-only') {
          throw new CodexForkPostureError(
            'A read-only Codex peer cannot be copied into a writable chat.'
          )
        }
        const receipt = await rpc.request('thread/fork', {
          threadId: input.providerSessionId,
          cwd: launch.cwd,
          ephemeral: false,
          excludeTurns: true,
          ...codexStructuredPermissionPolicy(ceiling)
        })
        return { receipt, codexHome }
      }
    )
    const copy = forkedThread(receipt, input.providerSessionId)
    const codexForkPermissionMode = await waitForPromiseWithSignal(
      confirmCodexForkPosture({
        receipt,
        ceiling,
        threadId: copy.sessionId,
        filePath: copy.filePath,
        codexHome,
        signal: bounds.signal
      }),
      bounds.signal
    )
    return { ...copy, codexForkPermissionMode }
  } catch (error) {
    if (error instanceof CodexCopyAccountMismatchError || error instanceof CodexForkPostureError) {
      throw error
    }
    throw new Error(
      isCodexAppServerUnsupportedError(error)
        ? 'This Codex version cannot copy a chat. Update Codex to fork this chat.'
        : 'Codex could not copy this chat.',
      { cause: error }
    )
  }
}

/**
 * Deletes a thread `copyCodexConversation` made, through Codex's own `thread/delete` on a
 * short-lived app-server, so Codex's thread index stays consistent with its rollouts. Answers
 * false, deleting nothing, when the installed Codex has no `thread/delete`.
 */
export async function deleteCodexConversationCopy(
  deps: CodexConversationCopyDeps,
  input: DeleteInput,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<boolean> {
  try {
    await onCopyAppServer(deps, input, copySignal(options), (rpc) =>
      rpc.request('thread/delete', { threadId: input.copy.sessionId })
    )
    return true
  } catch (error) {
    if (isCodexAppServerUnsupportedError(error)) {
      return false
    }
    throw error
  }
}

function forkedThread(result: unknown, originalThreadId: string): AiVaultConversationCopy {
  const thread =
    result && typeof result === 'object' && 'thread' in result ? result.thread : undefined
  if (!thread || typeof thread !== 'object' || !('id' in thread)) {
    throw new Error('Codex answered the fork without a thread.')
  }
  const { id } = thread
  if (typeof id !== 'string' || !id.trim()) {
    throw new Error('Codex returned an invalid copied thread identity.')
  }
  if (id === originalThreadId) {
    throw new Error('Codex returned the original thread instead of a copy.')
  }
  if ('ephemeral' in thread && thread.ephemeral === true) {
    throw new Error('Codex did not save the copied thread.')
  }
  const path = 'path' in thread ? thread.path : undefined
  return { sessionId: id, ...(typeof path === 'string' && path ? { filePath: path } : {}) }
}

/** Copy children have their own cleanup lifecycle; they never gate the original chat's start. */
export class CodexConversationCopies {
  private readonly shutdown = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  constructor(private readonly deps: CodexConversationCopyDeps) {}

  copy: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = (input) =>
    this.track(copyCodexConversation(this.deps, input, { signal: this.shutdown.signal }))

  deleteCopy: NonNullable<StructuredAgentSessionAdapter['deleteConversationCopy']> = (input) =>
    this.track(deleteCodexConversationCopy(this.deps, input, { signal: this.shutdown.signal }))

  private async track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work)
    try {
      return await work
    } finally {
      this.pending.delete(work)
    }
  }

  /** Stops every copy under way; settles once each copy's app-server has been reaped. */
  async closeAll(): Promise<void> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending)
  }
}
