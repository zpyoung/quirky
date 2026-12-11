// An ACP child's handshake, run after the host has published it: initialize, reopen the chat's
// session or start a new one, then return its protocol facts to the host. A saved session the
// agent cannot reopen is replaced by a new one, with a warning row that any later start writes if
// this one never did; while a reopened session replays history the journal already holds, nothing
// it sends is written except context usage.

import { realpath } from 'node:fs/promises'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { compareAppVersions, isValidAppVersion } from '../../shared/app-version'
import { readDeliveredMcpServers } from '../mcp-servers/mcp-launch-servers'
import type { McpServer } from './generated/acp-protocol.generated'
import {
  AgentSessionAcquisitionRefusal,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { readAntigravityChatLaunchAccount } from '../antigravity/antigravity-session-process'
import type { StructuredAgentSessionProviderOpenResult } from '../native-chat/agent-session-wire/structured-agent-session-provider-open-contract'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import { readAcpKeptPrompt } from './acp-kept-prompt'
import {
  ACP_REOPEN_FAILED,
  acpReopenTakeover,
  acpSessionNotRestoredRow,
  listAcpSessionCwd
} from './acp-session-reopen-failure'
import { ACP_HANDLE_TRANSPORT, acpAgentName } from './acp-structured-agent-definitions'
import { NO_ACP_CHILD_STOPS, probeAcpChildStops } from './acp-structured-child-stop'
import type { AcpStructuredConnection } from './acp-structured-connection'
import type { AcpStructuredLane } from './acp-structured-lane'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpStructuredOptions } from './acp-structured-options'
import type { AcpStructuredPrompts } from './acp-structured-prompts'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import { AcpStructuredTurns, type AcpStructuredTurnsDeps } from './acp-structured-turns'
import { ACP_OPTION_WRITE_TIMEOUT_MS } from './acp-structured-session-adapter-deps'
import {
  assertAcpStartingSession,
  isAcpReadySession,
  type AcpStructuredChild
} from './acp-structured-child'

type AcpHandshakeInput = {
  acquire: StructuredAgentSessionAcquireInput
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  launch: AcpStructuredLaunch
  connection: AcpStructuredConnection
  options: AcpStructuredOptions
  prompts: AcpStructuredPrompts
  child: AcpStructuredChild
  abandoned: () => boolean
  lanes: {
    create: (providerSessionId: string, attaching?: boolean) => AcpStructuredLane
    clear: () => void
    finishLoad: () => void
  }
  onSettled: AcpStructuredTurnsDeps['settle']
}

export async function initializeAcpStructuredSession(
  input: AcpHandshakeInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { acquire, deps, launch, connection, options, prompts, child, onSettled } = input
  const { spec } = deps
  const sessionId = acquire.identity.sessionId
  const now = deps.now ?? Date.now
  const assertStarting = () => assertAcpStartingSession(child, input.abandoned)
  const agentName = acpAgentName(spec.agent)
  assertStarting()
  const initialized = await connection.initialize()
  assertStarting()
  // Chosen here, on the machine Grok runs on, from the environment it was launched with.
  const authMethodId = launch.spec.authMethod?.({
    advertised: (initialized.authMethods ?? []).map((method) => method.id),
    env: launch.env
  })
  const setup = { authMethodId, resumePreference: launch.spec.resumePreference }
  const resume = launch.resume
  const expectedAccount = acquire.antigravityAccountForResume
  if (expectedAccount) {
    const actual = readAntigravityChatLaunchAccount(sessionId, acquire.fence)
    if (actual?.generation !== input.generation || actual.accountKey !== expectedAccount) {
      throw new AgentSessionAcquisitionRefusal(
        'The Antigravity launch used a different account.',
        'accountSwitchInProgress'
      )
    }
    if (!resume) {
      throw new AgentSessionAcquisitionRefusal(
        'The previous Antigravity conversation cannot be reopened.',
        'historyInOtherAccount'
      )
    }
  }
  const relay = connection.relay
  const kept = relay?.placement.reattaching === true
  const mode = (kept ? spec : launch.spec).permissionModeConfig
  const choice = acquire.permissionMode ?? 'ask'
  // The executable on disk need not be the one already held by the daemon.
  const version = (kept ? undefined : launch.version) ?? initialized.agentInfo?.version
  const minimum = mode?.minimumVersion
  const versioned = version && isValidAppVersion(version) ? version : null
  const legacyVersion = Boolean(minimum && versioned && compareAppVersions(versioned, minimum) < 0)
  const keptOptions = connection.keptOptions
  if (kept) {
    relay.placement.assertAcpOwnerCurrent?.()
    const keptFullAccess = relay.placement.process?.relay?.acpFullAccess
    if (
      !resume ||
      resume.sessionId !== acquire.identity.providerHandle?.nativeId ||
      !keptOptions ||
      keptFullAccess !== (choice === 'full-access')
    ) {
      throw new AgentSessionRelayAdoptionError(
        'The kept ACP process and session receipt do not prove this chat’s permission mode'
      )
    }
    child.spec = spec
    if (mode) {
      const config = keptOptions.config?.options ?? keptOptions.initial.configOptions ?? []
      const category = spec.dialect.permissionConfig?.category ?? 'mode'
      const reported = config.filter((option) => option.category === category)
      const [selector] = reported
      if (legacyVersion && reported.length === 0 && (choice === 'ask' || keptFullAccess)) {
        child.spec = { ...child.spec, permissionModeConfig: undefined }
      } else if (
        legacyVersion ||
        (!keptOptions.config &&
          !spec.dialect.permissionConfig &&
          !mode.reopenReportsEnforcedMode) ||
        reported.length !== 1 ||
        selector?.type !== 'select' ||
        mode.values[choice] === undefined ||
        selector.currentValue !== mode.values[choice]
      ) {
        // The existing setter cannot confirm a write without releasing pending approval replay.
        throw new AgentSessionRelayAdoptionError(
          'The kept ACP session has no matching enforced permission receipt'
        )
      }
    } else if (choice !== 'ask' && !keptFullAccess) {
      throw new AgentSessionRelayAdoptionError(
        'The kept ACP agent cannot prove that permission mode'
      )
    }
    child.fullAccess = keptFullAccess
  } else if (legacyVersion && choice === 'auto') {
    throw new Error(`${agentName} requires version ${minimum} or newer for Auto approval`)
  }
  const mcpServers: McpServer[] = []
  if (!kept && launch.mcpWorkspaceId) {
    const servers = await readDeliveredMcpServers({
      agent: spec.agent,
      worktreeId: launch.mcpWorkspaceId,
      env: launch.env,
      stdioOnly: initialized.agentCapabilities?.mcpCapabilities?.http !== true
    })
    assertStarting()
    for (const server of servers) {
      mcpServers.push(
        'url' in server
          ? { ...server, type: 'http', headers: [] }
          : {
              ...server,
              env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value }))
            }
      )
    }
  }
  let started: Awaited<ReturnType<AcpStructuredConnection['start']>> | null = null
  let liveLane: AcpStructuredLane | null = null
  let takeover: ReturnType<typeof acpReopenTakeover> | null = null
  if (resume) {
    let cwd = launch.cwd
    if (
      !kept &&
      spec.dialect.reopenMovesSession &&
      initialized.agentCapabilities?.sessionCapabilities?.list != null
    ) {
      const listed = await listAcpSessionCwd(connection, resume.sessionId, assertStarting)
      if (listed && listed !== cwd && (await realpath(listed)) !== (await realpath(cwd))) {
        throw new Error('The saved ACP conversation belongs to another directory.')
      }
      cwd = listed ?? cwd
      assertStarting()
    }
    const attaching = input.lanes.create(resume.sessionId, !kept)
    liveLane = attaching
    try {
      started = await connection.start({
        cwd,
        mcpServers,
        sessionId: resume.sessionId,
        ...setup
      })
      assertStarting()
      if (expectedAccount && (started.kind === 'new' || started.sessionId !== resume.sessionId)) {
        throw new AgentSessionAcquisitionRefusal(
          'Antigravity did not reopen the same conversation.',
          'historyInOtherAccount'
        )
      }
      if (!kept) {
        input.lanes.finishLoad()
        attaching.translator.finishLoad()
      }
    } catch (error) {
      if (kept) {
        throw new AgentSessionRelayAdoptionError(error)
      }
      assertStarting()
      if (expectedAccount) {
        throw new AgentSessionAcquisitionRefusal(
          'Antigravity could not reopen the previous conversation.',
          'historyInOtherAccount'
        )
      }
      if (resume.requireRestore) {
        throw error
      }
      takeover = acpReopenTakeover(error, resume, {
        over: connection.closed || input.abandoned(),
        now: now(),
        warn: (fields) => deps.logger?.warn(ACP_REOPEN_FAILED, { ...fields, sessionId })
      })
      // A new session takes the old one's place, with a new lane, so nothing of the failed
      // attach's window outlives it.
    }
  }
  if (!started || !liveLane) {
    liveLane?.dispose()
    input.lanes.clear()
    started = await connection.start({ cwd: launch.cwd, mcpServers, ...setup })
    assertStarting()
    liveLane = input.lanes.create(started.sessionId)
  }
  const childStops = kept ? NO_ACP_CHILD_STOPS : await probeAcpChildStops(connection, spec.dialect)
  assertStarting()
  relay?.placement.assertAcpOwnerCurrent?.()
  if (keptOptions) {
    options.adoptKeptSession(keptOptions)
  } else {
    options.adoptSession(started.response, started.kind === 'new' ? 'new' : 'loaded')
  }
  liveLane.apply(
    liveLane.translator.contextModels(keptOptions?.initial.models ?? started.response.models, now())
  )
  if (mode && !kept) {
    const selector = options.permissionSelector()
    if (legacyVersion || (minimum && !versioned && selector.current === undefined)) {
      if (choice === 'auto') {
        throw new Error(`${agentName} did not offer Auto approval`)
      }
      child.spec = { ...child.spec, permissionModeConfig: undefined }
    } else {
      const requested = mode.values[choice] ?? mode.values.ask
      const reportsMode = launch.spec.dialect.permissionConfig || mode.reopenReportsEnforcedMode
      if (!reportsMode || selector.current !== requested) {
        if (
          choice === 'auto' &&
          selector.choices.length > 0 &&
          !selector.choices.some((option) => option.value === requested)
        ) {
          throw new Error(`${agentName} did not offer Auto approval`)
        }
        const { configOptions } = await connection.setConfigOption(selector.id, requested)
        assertStarting()
        if (configOptions.find((option) => option.id === selector.id)?.currentValue !== requested) {
          throw new Error('Permission mode could not be confirmed')
        }
        options.adoptSession(
          { ...started.response, configOptions },
          started.kind === 'new' ? 'new' : 'loaded'
        )
      }
    }
  }
  const defaultModel = spec.dialect.newSessionModel
  if (
    started.kind === 'new' &&
    !acquire.options?.model &&
    defaultModel &&
    options.read().models.some((model) => model.id === defaultModel)
  ) {
    const write = options.write('model', defaultModel)
    if (write?.method === 'config') {
      options.adoptConfigOptions(
        (await connection.setConfigOption(write.configId, write.value)).configOptions
      )
    } else if (write?.method === 'model') {
      await connection.setModel(write.modelId)
      options.adoptModel(write.modelId)
    }
    assertStarting()
    options.useAsMessageDefault()
  }
  const resumeCursor = kept
    ? undefined
    : await launch.spec.configureStartupModel?.({
        launch,
        connection,
        options,
        signal: acquire.signal,
        started: started.kind,
        availableModels: started.response.models?.availableModels,
        timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS
      })
  assertStarting()
  const link: AgentSessionProviderHandleLink | undefined = kept
    ? undefined
    : {
        linkId:
          deps.mintLinkId?.() ??
          `${spec.agent}-${acquire.fence}-${started.sessionId}`.slice(0, 128),
        origin: started.kind === 'new' ? 'created' : 'resumed',
        mintedAtFence: acquire.fence,
        observedAt: now(),
        handle: {
          transport: ACP_HANDLE_TRANSPORT,
          agent: spec.agent,
          nativeId: started.sessionId,
          ...(resumeCursor !== undefined ? { resumeCursor } : {})
        },
        ...takeover
      }
  const reading = liveLane
  const unbind = acquire.events?.bindReadingControl?.({
    pauseReading: () => connection.pauseReading(),
    resumeReading: () => {
      connection.resumeReading()
      reading.retry()
    }
  })
  if (unbind) {
    child.unbindReadingControl = unbind
  }
  if (connection.exited || connection.closed) {
    throw new Error(connection.stderrTail() || `${spec.command} exited while starting`)
  }
  // The chat says once per lost conversation that the agent forgot it, this start's loss included.
  const lost = [
    ...(launch.resume?.unannouncedLosses() ?? []),
    ...(takeover?.replaces ? [takeover.replaces.key] : [])
  ]
  for (const key of lost) {
    liveLane.apply(acpSessionNotRestoredRow(key, started.sessionId, agentName))
  }
  assertStarting()
  Object.assign(child, {
    childStops,
    lane: liveLane,
    turns: new AcpStructuredTurns({
      connection,
      withdrawRequests: () => prompts.withdrawAll(),
      lane: liveLane,
      agentName,
      compactCommand: spec.dialect.compactCommand,
      ...(spec.dialect.withdrawRequestsOnPromptEnd
        ? { onPromptEnded: () => prompts.withdrawAll('turn') }
        : {}),
      now,
      settle: onSettled
    })
  })
  if (!isAcpReadySession(child)) {
    throw new Error('ACP session did not open')
  }
  if (kept && connection.keptPrompt) {
    const work = readAcpKeptPrompt(deps.readJournal?.(sessionId), acquire.fence, started.sessionId)
    if (work) {
      reading.keepPrompt(work)
      child.turns.keep(
        work.submission.clientMessageId,
        work.submission.dispatchState === 'accepted',
        connection.keptPrompt
      )
    }
  }
  if (relay) {
    const { written } = acquire.events ?? {}
    await relay.releaseReplay(
      written
        ? {
            flush: () => reading.flushRelayOutput(),
            written: () => written.call(acquire.events),
            turnId: () => reading.openTurnId
          }
        : undefined
    )
    if (kept && !relay.exited) {
      child.childStops = await probeAcpChildStops(connection, spec.dialect)
    }
  }
  return {
    ...(link ? { link } : {}),
    reportedOptions: options.read().current,
    catalogListing: options.startListing()
  }
}
