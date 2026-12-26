// One Pi-Bolt chat on the whole session host, for checks that go through a person's own commands:
// sends, the queue, answers to views, dialogs and moving the chat to another agent.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eventually, STANDIN_KEY } from './harness-bridge-host.mjs'

const SESSION = 'session-decisions'
const DESKTOP = { callerKey: 'client-1' }
export const PHONE = { callerKey: 'phone-1' }
const OTHER_AGENT = 'codex'
const OTHER_HOME = { variable: 'CODEX_HOME', path: '/nowhere/codex' }

/** The agent a chat can be moved to: it starts, and takes every message without a word. */
function silentAgent(host, received) {
  return {
    supportsLocation: () => true,
    acquire: async ({ fence, spawnToken }) => ({
      process: {
        hostId: 'local',
        pid: process.pid,
        processStartTimeMs: 1,
        spawnToken
      },
      acquisitionGeneration: `silent-${fence}`,
      link: {
        linkId: `link-silent-${fence}`,
        handle: host.codexProviderHandle('019fd532-7c11-7a90-b6de-4e1a2c3d5f60'),
        origin: 'created',
        mintedAtFence: fence,
        observedAt: Date.now()
      }
    }),
    open: async () => ({ reportedOptions: { model: '' } }),
    dispatch: async (sent) => {
      received.push(sent)
      return { state: 'admitted' }
    },
    closeSession: async () => true,
    acknowledgeSessionRelease: () => {},
    releaseAcquisition: async () => true,
    cancelTurn: async () => ({ cancelled: true }),
    answerPrompt: async () => {},
    setOption: async () => {}
  }
}

/** For the `openWith` of a case. `takesAnswers` is the setting "Answers from cards", and
 *  `chatTurnTrace` what the host's Observe says of a turn. `prepare` gets the whole host before the
 *  chat starts, and what it answers is added to the chat. */
export const onRealHost =
  ({ takesAnswers = true, chatTurnTrace, prepare } = {}) =>
  async ({
    host,
    roster,
    agent,
    agentDir,
    environment,
    project,
    workspace,
    stateDirectory,
    store,
    journalDatabase,
    logger,
    log,
    decide,
    requests,
    root,
    release
  }) => {
    const receivedElsewhere = []
    const resolveWorkspacePath = async () => project
    let sessions = null
    let mounted = null
    const lifecycle = host.createStructuredAgentSessionLifecycleDelivery({
      handle: (event) => sessions?.handleAdapterEvent(event),
      logger,
      drainObservedExits: async () => mounted?.drainObservedExits()
    })
    const other = silentAgent(host, receivedElsewhere)
    const agents = new host.StructuredAgentRegistry(
      host.claudeAndCodexAgents(other).registrations()
    )
    mounted = host.createStructuredAgentSessionRosterHost({
      context: {
        deps: {
          stateDirectory,
          hostId: 'local',
          claimKeyId: 'key-1',
          resolveWorkspacePath,
          resolveLaunchArgs: () => [],
          logger
        },
        store,
        journalDatabase,
        environment: host.createStructuredAgentEnvironmentResolvers({
          resolveEnvironment: async () => environment
        }),
        deliverLifecycle: lifecycle.deliver,
        followUps: host.createStructuredAgentSessionDispatchFollowUps({
          host: () => sessions,
          logger
        }),
        host: () => sessions
      },
      agents,
      listRecords: () => store.listRecords()
    })
    // Only these two: the roster's other agents are programs of this machine.
    mounted.mount(roster.find(agent))
    sessions = new host.StructuredAgentSessionHost({
      store,
      agents,
      adapter: new host.StructuredAgentSessionAdapterRouter(agents, () => mounted.closeAll()),
      recoveryCapsule: new host.AgentSessionRecoveryCapsule(stateDirectory),
      journalDatabase,
      claimKeyId: 'key-1',
      probeOwner: host.createStructuredAgentSessionOwnerProbe('local'),
      resolveWorkspacePath,
      takesViewAnswers: () => takesAnswers,
      ...(chatTurnTrace ? { chatTurnTrace } : {}),
      logger
    })

    const newOperationId = () => host.createStructuredAgentSessionOperationId(randomUUID)
    const onHost = {
      agent,
      sessions,
      /** One more chat of this host. */
      another: (id) => openChat(id),
      async close() {
        sessions.stopDelivery()
        await lifecycle.drain()
        await sessions.flushAllStreamedEvents({ trigger: 'quit' })
        await lifecycle.drain()
        mounted.stopAtRestCommands()
        await release()
      }
    }
    const openChat = (sessionId) => {
      const envelope = (method, fields, operationId = newOperationId()) => ({
        sessionId,
        clientOperationId: operationId,
        expectedRuntimeFence: store.getRecord(sessionId).lease.runtimeFence,
        payloadFingerprint: host.structuredAgentSessionPayloadFingerprint({
          method,
          sessionId,
          fields
        })
      })
      const mutation = (method, fields, operationId) => ({
        envelope: envelope(method, fields, operationId),
        ...fields
      })
      const rows = async () => {
        if (!store.getRecord(sessionId)) {
          return []
        }
        await sessions.flushStreamedEvents(sessionId)
        return (await sessions.journalSnapshot(sessionId)).items
      }
      const turns = async () =>
        (await rows()).flatMap(({ body }) => host.readAgentJournalTurn(body) ?? [])
      const ended = async () => (await turns()).filter(({ state }) => state !== 'running')

      return {
        log,
        sessionId,
        record: () => store.getRecord(sessionId),
        /** Writes one row beside what the agent does, as another part of the host would. */
        append: async (name, body) =>
          (await sessions.lifetime.conversation(sessionId)).journal.appendItem(
            { provider: 'quirky', clientMessageId: name },
            body,
            {
              fence: store.getRecord(sessionId).lease.runtimeFence,
              turnScope: { kind: 'thread' }
            }
          ),
        project,
        root,
        decide,
        requests,
        rows,
        ended,
        receivedElsewhere,
        statusRows: async () =>
          (await rows()).flatMap(({ body }) => (body.kind === 'status' ? [body.text] : [])),
        async start() {
          const attached = await sessions.attach(
            DESKTOP,
            host.hostTestAttachParams(null, {
              envelope: {
                sessionId,
                clientOperationId: newOperationId(),
                expectedRuntimeFence: null,
                payloadFingerprint: '0'.repeat(64)
              },
              location: { executionHostId: 'local', wslDistro: null, ...workspace },
              provider: agent,
              agent,
              accountHome: { variable: 'PI_CODING_AGENT_DIR', path: agentDir },
              providerHandle: undefined
            })
          )
          assert.equal(attached.ok, true, JSON.stringify(attached))
        },
        /** Sends as a person does, without waiting for what follows. */
        async post(text) {
          const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
          const sent = await sessions.send(DESKTOP, mutation('agentSession.send', { body }))
          assert.equal(sent.ok, true, JSON.stringify(sent))
        },
        /** Waits until `count` turns have ended in all, and nothing more is running or queued.
         *  `check` may give up earlier by throwing. */
        async settled(count, { limitMs, check } = {}) {
          const isThere = async () => {
            await check?.()
            return (await ended()).length >= count
          }
          await eventually(`${count} ended turns`, isThere, limitMs)
          // Long enough for a second follow-up to show itself.
          await new Promise((resolve) => setTimeout(resolve, 400))
          const all = await turns()
          assert.equal(all.length, count, JSON.stringify(all))
          assert.ok(all.every(({ state }) => state !== 'running'))
        },
        /** Answers a view as one of the chat's owners. */
        reply: (fields, { as = DESKTOP, operationId } = {}) =>
          sessions.replyToView(as, mutation('agentSession.view.reply', fields, operationId)),
        newOperationId,
        /** Has a person go on with the chat's request in the chat `next`. */
        async startFresh(next, note) {
          const person = { person: true }
          const preview = await sessions.freshStarts.preview(sessionId, person)
          assert.equal(preview.ok, true, JSON.stringify(preview))
          const fields = { previewId: preview.previewId, note }
          const params = mutation('agentSession.freshStart', fields)
          const started = await sessions.freshStarts.start(params, person, {
            newSessionId: () => next.sessionId,
            async create({ text }) {
              await next.start()
              await next.post(text)
            }
          })
          assert.equal(started.ok, true, JSON.stringify(started))
        },
        /** Ends the program and lets the next message start another over the same Pi session. */
        async restartPiBolt() {
          const { pid } = store.getRecord(sessionId).lease.ownerProcess
          await sessions.close(sessionId, 'evict')
          assert.throws(() => process.kill(pid, 0), /ESRCH/)
          return pid
        },
        /** Stops the turn at work, as a person's Stop does. */
        async cancel() {
          const { turnId } = (await turns()).findLast(({ state }) => state === 'running')
          await sessions.cancel(DESKTOP, mutation('agentSession.cancel', { turnId }))
        },
        programPid: () => store.getRecord(sessionId).lease.ownerProcess?.pid,
        async answerApproval({ itemId, revision }, optionId) {
          const fields = { itemId, expectedRevision: revision, optionId }
          const answered = await sessions.respondToPrompt(DESKTOP, {
            kind: 'approval',
            ...mutation('agentSession.respondTo:approval', fields)
          })
          assert.equal(answered.ok, true, JSON.stringify(answered))
        },
        async answerQuestion({ itemId, revision }, optionId) {
          const fields = { itemId, expectedRevision: revision, optionId }
          const answered = await sessions.respondToPrompt(DESKTOP, {
            kind: 'question',
            ...mutation('agentSession.respondTo:question', fields)
          })
          assert.equal(answered.ok, true, JSON.stringify(answered))
        },
        /** Changes a view as `quirky view update` does for the chat's own agent. */
        reviseView: (viewId, expectedVersion, spec) =>
          sessions.views.update(
            mutation('agentSession.view.update', { viewId, expectedVersion, spec })
          ),
        async moveToOtherAgent(fields = {}) {
          const params = { agent: OTHER_AGENT, interrupt: 'none', carryPrompts: true, ...fields }
          const moved = await sessions.switchHarness(
            DESKTOP,
            mutation('agentSession.switchHarness', params),
            {
              resolveAccountHome: async () => OTHER_HOME,
              accountHomeResolves: async () => true
            }
          )
          assert.equal(moved.status, 'switched', JSON.stringify(moved))
        },
        keyIsNowhere: async () => !JSON.stringify(await rows()).includes(STANDIN_KEY),
        ...onHost
      }
    }
    const prepared = await prepare?.({
      host,
      sessions,
      store,
      agent,
      agentDir,
      project,
      workspace,
      stateDirectory,
      journalDatabase,
      lead: SESSION
    })
    return { ...prepared, ...openChat(SESSION) }
  }
