// Making a reservation real for an ACP agent: open its connection (which spawns and owns the
// process) and record it before any handshake, so the host publishes the child at spawn. The
// handshake (`acp-structured-handshake`) runs after: initialize, then reattach the session this chat
// proved with `session/load` (`session/resume` for an agent that cannot load) or start a new one,
// and the host receives protocol facts once that session answers. The handshake has no time bound of
// its own: the host's startup limit, or a close, Stop or quit, stops it at any point.

import { isLimitedChatSession } from '../native-chat/limited-chat-session-gate'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import type { AcpAgentConnectionOptions } from './acp-agent-connection'
import { AcpRelayConnection } from './acp-relay-connection'
import {
  AgentSessionPreSpawnError,
  type AgentSessionAcquisition,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import { providerSpawnedProcessIdentity } from '../provider-process/provider-spawned-process-identity'
import { acpPrivateTempConnect } from './acp-private-temp'
import {
  assertAcpStartingSession,
  isAcpReadySession,
  type AcpStructuredChild
} from './acp-structured-child'
import type { AcpSessionEvent } from './acp-session-runtime'
import type { AcpStructuredConnection } from './acp-structured-connection'
import { ACP_HANDLE_TRANSPORT, acpAgentName } from './acp-structured-agent-definitions'
import { AcpStructuredLane, acpLaneChildWorkDelivery } from './acp-structured-lane'
import { NO_ACP_CHILD_STOPS } from './acp-structured-child-stop'
import { prepareAcpStructuredLaunch } from './acp-structured-launch-preparation'
import { AcpStructuredOptions } from './acp-structured-options'
import { AcpStructuredPrompts } from './acp-structured-prompts'
import { asReattachHistory, routeAcpSessionEvent } from './acp-structured-session'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from './acp-structured-turns'
import {
  RequestPermissionResponseSchema,
  type RequestPermissionResponse
} from './generated/acp-protocol.generated'
import {
  workflowReadOnlyGate,
  workflowReadOnlyGateInstalled
} from '../native-chat/workflows/workflow-read-only-gate'
import { workflowAcpResponse } from '../native-chat/workflows/workflow-tool-mapping'
import { isConsultPeerSession } from '../native-chat/consult-peer-session-gate'
import {
  acpLeadConsultResponse,
  acpPeerPermissionResponse,
  acpPeerRequestReply
} from './acp-structured-consult-permissions'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'

/** Frames an agent may send before its session exists; past this they are dropped. */
const MAX_EARLY_FRAMES = 2_048

export async function acquireAcpStructuredSession(input: {
  acquire: StructuredAgentSessionAcquireInput
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  /** The spawn was aborted; checked until the spawn, after which `track` hands it the connection. */
  abandoned: () => boolean
  /** Registers the connection so a close during the acquire can stop it. */
  track: (connection: AcpStructuredConnection) => void
  /** The process's exit, observed while or after the session exists. */
  onExit: (session: AcpStructuredChild | null) => void
  /** The protocol broke with the process perhaps still running. Null while starting: then the
   *  start itself fails. */
  onConnectionLost: (session: AcpStructuredChild | null, error: Error) => void
  onSettled: AcpStructuredTurnsDeps['settle']
  forceClose: (sessionId: string) => void
}): Promise<{
  acquisition: AgentSessionAcquisition
  session: AcpStructuredChild
}> {
  const { acquire, deps, generation } = input
  const { spec } = deps
  const agentName = acpAgentName(spec)
  const sessionId = acquire.identity.sessionId
  const now = deps.now ?? Date.now
  const events = acquire.events
  const sink = events ? providerTimelineSink(events) : null
  if (!sink) {
    throw new AgentSessionPreSpawnError(new Error(`${spec.agent} chats need a journal sink`))
  }
  const closedBeforeSpawn = () => {
    if (input.abandoned()) {
      throw new AgentSessionPreSpawnError(new Error(`${agentName} was closed before it started`))
    }
  }
  closedBeforeSpawn()
  const launch = await prepareAcpStructuredLaunch(deps, acquire, closedBeforeSpawn)
  let session: AcpStructuredChild | null = null
  // A slot rather than a `let`: closures read it, and control-flow narrowing cannot see them write.
  const slot: { lane: AcpStructuredLane | null; reattaching: boolean } = {
    lane: null,
    reattaching: false
  }
  const options = new AcpStructuredOptions(launch.spec.dialect)
  // Only Quirky's own prompt may ask the person, as with permissions: a turn the agent began itself
  // has nobody waiting on it. What a settled request carries still shows in that turn.
  const prompts = new AcpStructuredPrompts(
    () => slot.lane,
    () =>
      isAcpReadySession(session) &&
      session.turns?.acceptsRequests === true &&
      !isConsultPeerSession(sessionId),
    () =>
      isAcpReadySession(session) &&
      (session.turns.acceptsRequests ||
        (!session.turns.running && !session.turns.stopped && session.lane.openTurnId !== null))
  )
  const early: (() => void)[] = []
  const whenLane = (deliver: () => void): void => {
    if (slot.lane) {
      deliver()
    } else if (early.length < MAX_EARLY_FRAMES) {
      early.push(deliver)
    }
  }
  // No await for an agent without the flag: nothing may come between the last abort check and spawn.
  const connect =
    !launch.spec.sessionStore && spec.privateTempDirectory
      ? await acpPrivateTempConnect(deps, closedBeforeSpawn)
      : deps.connect
  const store =
    launch.spec.sessionStore &&
    (await launch.spec.sessionStore.prepare({
      dataDirectory: deps.dataDirectory,
      sessionId,
      launch,
      assertCurrent: closedBeforeSpawn
    }))
  const processLaunch = {
    command: launch.command,
    args: store?.args ?? launch.args,
    cwd: launch.cwd,
    env: store?.env ?? launch.env,
    envToDelete: launch.envToDelete
  }
  const handlers: AcpAgentConnectionOptions = {
    clientInfo: { name: 'quirky', version: '1' },
    clientCapabilities: spec.dialect.clientCapabilities,
    stderrDiagnostic: spec.dialect.stderrDiagnostic,
    ...(spec.signIn ? { signIn: spec.signIn } : {}),
    onPermission: (request, context) => {
      if (
        prompts.modelWritePending &&
        !isConsultPeerSession(sessionId) &&
        spec.dialect.modelConfirmation?.('session/request_permission', request)
      ) {
        return prompts
          .handle('session/request_permission', request, context, true)
          .then((reply) => RequestPermissionResponseSchema.parse(reply))
      }
      if (!isAcpReadySession(session) || !session.turns?.acceptsRequests) {
        // No prompt of Quirky's runs (a turn the agent began itself included), or a Stop or steer
        // is cutting it short: nobody is there to ask.
        return { outcome: { outcome: 'cancelled' } }
      }
      const permission = session.spec.permissionModeConfig
      const providerEnforcesPermission =
        permission !== undefined && !permission.fullAccessAnswersRequests
      // A peer is never asked about: its gate answers before workflow, full access or a prompt.
      if (isConsultPeerSession(sessionId)) {
        const answered = acpPeerPermissionResponse(request, launch.spec.dialect)
        if (answered.verdict === 'deny') {
          deps.logger?.warn('a consulted peer was refused a tool call', {
            scope: 'consult-peer-gate',
            sessionId,
            tool: request.toolCall.kind ?? 'unknown'
          })
        }
        return answered.response
      }
      // A read-only workflow answers before full access can, which would allow every edit.
      const gate = workflowReadOnlyGateInstalled() ? workflowReadOnlyGate(sessionId) : null
      const ask = (
        readOnly: boolean
      ): RequestPermissionResponse | Promise<RequestPermissionResponse> => {
        // Full access never answers a dialect's question, nor an agent that enforces the mode itself.
        const claimed = spec.dialect.request?.('session/request_permission', request)
        // A read-only workflow leaves what its gate cannot prove harmless to the owner.
        if (launch.fullAccess && !providerEnforcesPermission && !claimed && !readOnly) {
          // Full access: Quirky answers yes for the person, as the agent's own bypass flag would.
          const allow = request.options.find((option) => option.kind === 'allow_once')
          if (allow) {
            return { outcome: { outcome: 'selected', optionId: allow.optionId } }
          }
        }
        const leadConsult = acpLeadConsultResponse(request)
        if (leadConsult && !isConsultPeerSession(sessionId) && !isLimitedChatSession(sessionId)) {
          return leadConsult
        }
        return prompts
          .handle('session/request_permission', request, context)
          .then((reply) => RequestPermissionResponseSchema.parse(reply))
      }
      return gate
        ? gate.then((readOnly) => {
            const answered = readOnly ? workflowAcpResponse(readOnly, request) : null
            if (answered?.verdict === 'deny') {
              deps.logger?.warn('a read-only workflow refused a tool call', {
                scope: 'workflow-gate',
                sessionId,
                tool: request.toolCall.kind ?? 'unknown'
              })
            }
            return answered?.response ?? ask(readOnly !== null)
          })
        : ask(false)
    },
    onRequest: (method, params, context) => {
      const peerReply = isConsultPeerSession(sessionId)
        ? acpPeerRequestReply(spec.dialect, method, params)
        : undefined
      return peerReply === undefined
        ? prompts.handle(method, params, context)
        : Promise.resolve(peerReply)
    },
    onExtensionNotification: (method, params) =>
      whenLane(() =>
        slot.lane?.apply(
          slot.lane.translator.notification(
            method,
            slot.reattaching ? asReattachHistory(params) : params,
            now()
          )
        )
      ),
    onDiagnostic: (message) =>
      deps.logger?.warn('ACP agent protocol diagnostic', {
        scope: 'acp-diagnostic',
        sessionId,
        message
      }),
    // The protocol broke while the process may still run; the connection is already ending it.
    // Its stdout ending alone is not this: the agent may still answer Stop's cancel or exit.
    onClose: (error) => input.onConnectionLost(session, error),
    // A crash usually ends stdout first; the session's end still reads the agent's last words at
    // this proven exit.
    onExit: () => input.onExit(session)
  }
  const placement =
    !store && deps.openRelay
      ? await deps.openRelay(acquire, processLaunch, undefined, launch.start)
      : null
  const handle = acquire.identity.providerHandle
  let connection: AcpStructuredConnection
  const spawn = () => {
    closedBeforeSpawn()
    return connect(processLaunch, handlers)
  }
  try {
    connection = placement
      ? new AcpRelayConnection(
          placement,
          handlers,
          handle?.transport === ACP_HANDLE_TRANSPORT && handle.agent === spec.agent
            ? handle.nativeId
            : undefined
        )
      : launch.start
        ? await launch.start(processLaunch.command, spawn)
        : spawn()
  } catch (error) {
    await store?.cleanup()
    throw error
  }
  if (store) {
    connection.onExit(() => void store.cleanup())
  }
  // From here an abort closes this connection (the start's one canceller): whatever the agent left
  // unanswered fails at once and the process ends, whether or not its exit is proven yet.
  input.track(connection)
  connection.subscribe((event: AcpSessionEvent) =>
    whenLane(() => {
      if (slot.lane) {
        routeAcpSessionEvent({ lane: slot.lane, options }, event, now(), slot.reattaching)
      }
      if (
        isAcpReadySession(session) &&
        !session.ended &&
        event.kind === 'known' &&
        event.notification.update.sessionUpdate === 'config_option_update'
      ) {
        deps.onEvent?.({
          type: 'options-reported',
          sessionId,
          fence: acquire.fence,
          acquisitionGeneration: generation,
          reportedOptions: options.read().current
        })
      }
    })
  )
  const identity = providerSpawnedProcessIdentity(
    acquire,
    `${spec.agent} ACP agent`,
    deps.readProcessStartTime
  )
  /** `attaching`: the lane opens inside the attach window, before any frame queued so far. */
  const makeLane = (providerSessionId: string, attaching = false): AcpStructuredLane => {
    const lane = new AcpStructuredLane({
      sink,
      sessionId,
      agent: spec.agent,
      agentName,
      generation: placement ? acquire.spawnToken : generation,
      providerSessionId,
      dialect: spec.dialect,
      now,
      childStops: () => session?.childStops ?? NO_ACP_CHILD_STOPS,
      ...acpLaneChildWorkDelivery(deps, sessionId, events),
      logger: deps.logger ?? createStructuredAgentSessionLogger(),
      onInputAccepted: (clientMessageId) => {
        if (isAcpReadySession(session)) {
          session.turns?.accept(clientMessageId)
        }
      },
      onFailed: () => input.forceClose(sessionId)
    })
    slot.lane = lane
    slot.reattaching = attaching
    if (attaching) {
      lane.translator.beginLoad()
    }
    for (const deliver of early.splice(0)) {
      deliver()
    }
    return lane
  }
  await connection.spawned
  const pid = connection.pid
  if (pid === undefined) {
    throw new AgentSessionPreSpawnError(
      new Error(connection.stderrTail() || `${launch.command} could not be started`)
    )
  }
  if (!connection.exited) {
    store?.onStarted?.(acquire.fence, generation)
  }
  let process
  if (placement) {
    process = placement.process ?? {
      ...(await identity.read(pid)),
      relay: {
        protocolVersion: placement.channel.protocolVersion,
        daemonInstance: placement.channel.daemonInstance,
        relayId: placement.relayId
      }
    }
    await acquire.onSpawned?.(process)
  } else {
    await identity.onSpawned(pid)
    process = await identity.read(pid)
  }
  const child: AcpStructuredChild = {
    events,
    sessionId,
    fence: acquire.fence,
    acquisitionGeneration: generation,
    spec: launch.spec,
    connection,
    lane: null,
    turns: null,
    options,
    prompts,
    childStops: undefined,
    closeRequested: false,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    open: (signal) =>
      initializeAcpStructuredSession({
        acquire,
        deps,
        generation,
        launch,
        connection,
        options,
        prompts,
        child,
        abandoned: () => signal.aborted,
        lanes: {
          create: makeLane,
          clear: () => {
            slot.lane = null
          },
          finishLoad: () => {
            slot.reattaching = false
          }
        },
        onSettled: input.onSettled
      }),
    dispose: () => {
      slot.lane?.dispose()
      early.length = 0
    }
  }
  session = child
  assertAcpStartingSession(child, input.abandoned)
  return {
    acquisition: { process, acquisitionGeneration: generation },
    session: child
  }
}
