import { normalizeAgentProviderSession } from '../../shared/agent-session-resume'
import { OpenCodeCopyServerRouteError } from '../../shared/opencode-launch-command'
// The chat protocol saves an independent conversation; its ordinary CLI opens that copy.
import type { AgentSessionJournalIdentity } from '../../shared/agent-session-journal-types'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../shared/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import type { AiVaultConversationCopy } from '../../shared/ai-vault-resume-preparation'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { resolveOmpSessionsDir } from '../ai-vault/omp-session-root'
import { AcpRpcError } from './acp-errors'
import { acpAgentName } from './acp-structured-agent-definitions'
import type { AcpStructuredConnection } from './acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import type { AcpStoredSessionProcess } from './acp-session-store'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'

class AcpCopyAccountMismatchError extends Error {
  constructor() {
    super('Select the account this chat uses before opening its copy in a CLI.')
  }
}

export const ACP_CONVERSATION_COPY_TIMEOUT_MS = 60_000

export async function copyAcpConversation(
  deps: Pick<
    AcpStructuredSessionAdapterDeps,
    'spec' | 'readLaunch' | 'resolveLaunchArgs' | 'connect' | 'logger' | 'dataDirectory'
  >,
  input: {
    identity: AgentSessionJournalIdentity
    targetSessionId?: string
    providerSessionId: string
    accountHome: AgentSessionAccountHome
  },
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    track: (connection: AcpStructuredConnection) => void
  }
): Promise<AiVaultConversationCopy> {
  const name = acpAgentName(deps.spec)
  let slot: (AcpStoredSessionProcess & { finalize(id: string): Promise<void> }) | undefined
  const timeout = AbortSignal.timeout(options.timeoutMs ?? ACP_CONVERSATION_COPY_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  let connection: AcpStructuredConnection | null = null
  try {
    signal.throwIfAborted()
    const assertCopyLaunchArgs = deps.spec.assertCopyLaunchArgs
    if (assertCopyLaunchArgs) {
      assertCopyLaunchArgs(
        await waitForPromiseWithSignal(Promise.resolve(deps.resolveLaunchArgs?.() ?? []), signal)
      )
    }
    signal.throwIfAborted()
    const launch = await waitForPromiseWithSignal(deps.readLaunch(input.identity), signal)
    await assertCopyAccountSelected(deps, input.accountHome, launch.env, signal)
    if (launch.spec.sessionStore) {
      await prepareAcpLaunch(
        deps,
        async () => launch,
        () => signal.throwIfAborted()
      )
      slot = await launch.spec.sessionStore.prepareCopy({
        dataDirectory: deps.dataDirectory,
        sessionId: input.identity.sessionId,
        providerSessionId: input.providerSessionId,
        targetSessionId: input.targetSessionId,
        launch,
        assertCurrent: () => signal.throwIfAborted()
      })
    }
    const spawn = () => {
      signal.throwIfAborted()
      const spawned = deps.connect(
        {
          command: launch.command,
          args: slot?.args ?? launch.args,
          cwd: launch.cwd,
          env: slot?.env ?? launch.env,
          envToDelete: launch.envToDelete
        },
        { clientInfo: { name: 'quirky', version: '1' } }
      )
      options.track(spawned)
      return spawned
    }
    connection = launch.start
      ? await waitForPromiseWithSignal(launch.start(launch.command, spawn), signal)
      : spawn()
    const sessionId = await waitForPromiseWithSignal(
      forkAdvertised(connection, input.providerSessionId, launch.cwd),
      signal
    )
    await assertCopyAccountSelected(deps, input.accountHome, launch.env, signal)
    const providerSession = normalizeAgentProviderSession({ key: 'session_id', id: sessionId })
    if (!providerSession || providerSession.id !== sessionId) {
      throw new Error('The agent returned an invalid copied conversation identity.')
    }
    if (sessionId === input.providerSessionId) {
      throw new Error('The agent returned the original conversation instead of a copy.')
    }
    if (slot) {
      if (!(await connection.close().catch(() => false)) && !connection.exited) {
        throw new Error(
          'Could not stop the Antigravity copy process before saving the conversation.'
        )
      }
      connection = null
      await slot.finalize(sessionId)
    }
    const filePath =
      deps.spec.agent === 'omp'
        ? await resolveSessionFilePath(
            'omp',
            sessionId,
            {
              ompSessionsDir: resolveOmpSessionsDir({ env: launch.env })
            },
            signal
          )
        : undefined
    if (deps.spec.agent === 'omp' && !filePath) {
      throw new Error('OMP did not save the copied conversation in its pinned session directory.')
    }
    return {
      sessionId,
      ...(filePath ? { filePath } : {})
    }
  } catch (error) {
    if (
      error instanceof AcpCopyAccountMismatchError ||
      error instanceof OpenCodeCopyServerRouteError
    ) {
      throw error
    }
    throw new Error(
      error instanceof AcpRpcError && error.code === -32601
        ? `This ${name} version cannot copy a chat. Update ${name} to resume this chat in a new CLI.`
        : `${name} could not copy this chat.`,
      { cause: error }
    )
  } finally {
    const closed = await closeCopyConnection(deps, connection, input.identity.sessionId)
    if (slot) {
      const { cleanup } = slot
      if (connection && !connection.exited && !closed) {
        connection.onExit(() => void cleanup())
      } else {
        await cleanup()
      }
    }
  }
}

/**
 * Deletes a conversation `copyAcpConversation` made, through the agent's own `session/delete` on a
 * child of its own. Answers false, deleting nothing, when the agent does not advertise a delete.
 */
export async function deleteAcpConversationCopy(
  deps: Pick<
    AcpStructuredSessionAdapterDeps,
    'spec' | 'readLaunch' | 'connect' | 'logger' | 'dataDirectory'
  >,
  input: {
    identity: AgentSessionJournalIdentity
    targetSessionId?: string
    copy: AiVaultConversationCopy
    accountHome: AgentSessionAccountHome
  },
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    track: (connection: AcpStructuredConnection) => void
  }
): Promise<boolean> {
  if (deps.spec.sessionStore) {
    options.signal?.throwIfAborted()
    return deps.spec.sessionStore.deleteCopy({
      dataDirectory: deps.dataDirectory,
      targetSessionId: input.targetSessionId,
      providerSessionId: input.copy.sessionId
    })
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? ACP_CONVERSATION_COPY_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  let connection: AcpStructuredConnection | null = null
  try {
    signal.throwIfAborted()
    connection = (await openCopyConnection(deps, input, signal, options.track)).connection
    const { agentCapabilities } = await waitForPromiseWithSignal(connection.initialize(), signal)
    if (agentCapabilities?.sessionCapabilities?.delete == null) {
      deps.logger?.warn('ACP agent cannot delete a session; its conversation copy is kept', {
        scope: 'acp-conversation-copy',
        sessionId: input.identity.sessionId,
        copySessionId: input.copy.sessionId
      })
      return false
    }
    await waitForPromiseWithSignal(connection.deleteSession(input.copy.sessionId), signal)
    return true
  } finally {
    await closeCopyConnection(deps, connection, input.identity.sessionId)
  }
}

/** A child of the chat's own launch, for one copy or delete, once its account is still selected. */
async function openCopyConnection(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'readLaunch' | 'connect' | 'dataDirectory'>,
  input: { identity: AgentSessionJournalIdentity; accountHome: AgentSessionAccountHome },
  signal: AbortSignal,
  track: (connection: AcpStructuredConnection) => void
) {
  const launch = await waitForPromiseWithSignal(deps.readLaunch(input.identity), signal)
  signal.throwIfAborted()
  await assertCopyAccountSelected(deps, input.accountHome, launch.env, signal)
  const spawn = () => {
    signal.throwIfAborted()
    const connection = deps.connect(
      {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        env: launch.env,
        envToDelete: launch.envToDelete
      },
      { clientInfo: { name: 'quirky', version: '1' } }
    )
    track(connection)
    return connection
  }
  const connection = launch.start
    ? await waitForPromiseWithSignal(launch.start(launch.command, spawn), signal)
    : spawn()
  return { launch, connection }
}

async function closeCopyConnection(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'logger'>,
  connection: AcpStructuredConnection | null,
  sessionId: string
): Promise<boolean> {
  if (!connection || connection.exited || (await connection.close().catch(() => false))) {
    return true
  }
  deps.logger?.warn('ACP conversation copy child exit is unproven; retained for cleanup', {
    scope: 'acp-conversation-copy',
    sessionId
  })
  return connection.exited
}

async function forkAdvertised(
  connection: AcpStructuredConnection,
  sessionId: string,
  cwd: string
): Promise<string> {
  const { agentCapabilities } = await connection.initialize()
  if (agentCapabilities?.sessionCapabilities?.fork == null) {
    throw new AcpRpcError(-32601, 'session/fork is not advertised')
  }
  return connection.forkSession(sessionId, cwd)
}

/** Rederive selection at the fork boundaries; ordinary terminals still own their normal routing. */
async function assertCopyAccountSelected(
  { spec, dataDirectory }: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'dataDirectory'>,
  home: AgentSessionAccountHome,
  launchEnv: Record<string, string>,
  signal: AbortSignal
): Promise<void> {
  if ('kind' in home && home.kind === 'opencode') {
    const resolving = spec.account.resolve({ launchEnv, stateDirectory: dataDirectory })
    const selected = await waitForPromiseWithSignal(resolving, signal)
    if (!agentSessionAccountHomesEqual(home, selected)) {
      throw new AcpCopyAccountMismatchError()
    }
  }
}
