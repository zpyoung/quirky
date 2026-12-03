import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentLaunchReader } from '../runtime/structured-agent-launch-composition'
import type { AiVaultConversationCopy } from '../../shared/ai-vault-resume-preparation'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import {
  isCodexAppServerUnsupportedError,
  runCodexAppServerSession
} from './codex-app-server-session'
import type { CodexStructuredLaunch } from './codex-structured-session-state'

export const CODEX_CONVERSATION_COPY_TIMEOUT_MS = 60_000

export type CodexConversationCopyDeps = {
  readLaunch: StructuredAgentLaunchReader<CodexStructuredLaunch>
  runSession?: typeof runCodexAppServerSession
}

type CopyInput = Parameters<NonNullable<StructuredAgentSessionAdapter['copyConversation']>>[0]

class CodexCopyAccountMismatchError extends Error {
  constructor() {
    super('Select the account this chat uses before copying its conversation.')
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
  const timeout = AbortSignal.timeout(options.timeoutMs ?? CODEX_CONVERSATION_COPY_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  try {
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
    const result = await (deps.runSession ?? runCodexAppServerSession)(
      {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        cliPath: launch.command,
        env: { ...launch.env, CODEX_HOME: home.path },
        envToDelete: launch.envToDelete,
        timeoutMs: options.timeoutMs ?? CODEX_CONVERSATION_COPY_TIMEOUT_MS,
        signal,
        // Thread load can start plugin and MCP children that would outlive a root-only stop.
        treeKillOnFinish: true
      },
      (rpc) =>
        rpc.request('thread/fork', {
          threadId: input.providerSessionId,
          ephemeral: false,
          excludeTurns: true
        })
    )
    return forkedThread(result, input.providerSessionId)
  } catch (error) {
    if (error instanceof CodexCopyAccountMismatchError) {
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

  copy: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = async (input) => {
    const copy = copyCodexConversation(this.deps, input, { signal: this.shutdown.signal })
    this.pending.add(copy)
    try {
      return await copy
    } finally {
      this.pending.delete(copy)
    }
  }

  /** Stops every copy under way; settles once each copy's app-server has been reaped. */
  async closeAll(): Promise<void> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending)
  }
}
