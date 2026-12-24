import { fileURLToPath } from 'node:url'
import { createAcpAgentConnection } from '../../../src/main/acp/acp-agent-connection.ts'
import { declaredAcpLaunchSpec } from '../../../src/main/acp/acp-declared-launch-spec.ts'
import { AcpStructuredSessionAdapter } from '../../../src/main/acp/acp-structured-session-adapter.ts'
import {
  openProviderTimelineRig,
  SESSION
} from '../../../src/main/native-chat/agent-session-timeline/provider-timeline-assembler-test-support.ts'

const BRIDGE = fileURLToPath(new URL('./acp-bridge.mjs', import.meta.url))
const FENCE = 1

const bridgeArgs = (directory, options) => [BRIDGE, JSON.stringify({ directory, ...options })]

const spec = declaredAcpLaunchSpec({
  agent: 'pi-durable-prototype',
  displayName: () => 'Pi Durable prototype',
  command: () => process.execPath,
  args: () => [],
  verifyLaunch: async () => {},
  pinStart: () => undefined
})

/**
 * Quirky's real ACP adapter, protocol, process owner and on-disk journal, driving the bridge the way
 * they drive an agent a plugin declares. Nothing here stands in for Quirky's side.
 */
export async function openQuirkyAcpHost(directory, options) {
  const rig = await openProviderTimelineRig()
  const settled = []
  const lifecycle = []
  const permissionReplies = []
  let connection = null
  let agentPid = null
  let bridgeOptions = options
  let resume = null
  const launch = async () => ({
    spec,
    command: process.execPath,
    args: bridgeArgs(directory, bridgeOptions),
    cwd: directory,
    env: { PATH: process.env.PATH },
    envToDelete: [],
    fullAccess: false,
    resume
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: directory,
    connect: (providerLaunch, connectionOptions) => {
      connection = createAcpAgentConnection(providerLaunch, {
        ...connectionOptions,
        onPermission: async (request, context) => {
          const reply = await connectionOptions.onPermission(request, context)
          permissionReplies.push(reply.outcome.outcome)
          return reply
        }
      })
      return connection
    },
    onDispatchSettledLate: (settlement) => settled.push(settlement),
    onEvent: (event) => lifecycle.push(event)
  })
  const identity = {
    sessionId: SESSION,
    workspaceId: 'workspace-1',
    hostId: 'local',
    agent: spec.agent,
    providerHandle: null
  }
  return {
    adapter,
    settled,
    lifecycle,
    permissionReplies,
    journal: () => rig.rows(),
    async start({ sessionId, ...extra } = {}) {
      bridgeOptions = { ...options, ...extra }
      resume = sessionId
        ? { sessionId, key: sessionId, mayBeUnsaved: () => false, unannouncedLosses: () => [] }
        : null
      const acquired = await adapter.acquire({
        identity,
        fence: FENCE,
        spawnToken: crypto.randomUUID(),
        events: rig.eventSink
      })
      const opened = await adapter.open({
        sessionId: SESSION,
        fence: FENCE,
        acquisitionGeneration: acquired.acquisitionGeneration,
        signal: new AbortController().signal
      })
      // connection.pid is Quirky's supervisor, which can die while the agent lives on
      agentPid = await connection.requestExtension('_quirky/pid', {})
      return opened
    },
    send: (clientMessageId, text) =>
      adapter.dispatch({
        sessionId: SESSION,
        clientMessageId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
        fence: FENCE
      }),
    pid: () => agentPid,
    /** The first half of a person's Stop: the cancel Quirky sends the agent. */
    cancel: () => adapter.cancelTurn({ sessionId: SESSION, fence: FENCE }),
    /** The second half, in the host's own order: wait for the turn, then end the agent if asked to. */
    async endStoppedSession(stoppedAt) {
      await adapter.awaitStoppedRequestEnd(SESSION, stoppedAt)
      if (adapter.stopEndsSession(SESSION)) {
        await adapter.closeSession(SESSION)
      }
    },
    history: () => adapter.providerHistoryWindow({ identity }),
    taskStops: () => adapter.backgroundTaskStops(SESSION),
    extension: (method, params) => connection.requestExtension(method, params),
    killAgent: () => process.kill(agentPid, 'SIGKILL'),
    close: () => adapter.closeSession(SESSION)
  }
}
