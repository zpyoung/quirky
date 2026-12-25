import { mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../src/shared/app-environment.ts'
import { computeAgentSessionPayloadFingerprint } from '../../../src/shared/agent-session-mutation-envelope.ts'
import { agentJournalToolCallLifecycle } from '../../../src/shared/agent-journal-tool-call-lifecycle.ts'
import { readAgentJournalTurn } from '../../../src/shared/agent-session-turn-record.ts'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../src/shared/electron-remote-runtime-client-capabilities.ts'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id.ts'
import { setSecretStore } from '../../../src/shared/secret-store.ts'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope.ts'
import { getStructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-registry.ts'
import { Store } from '../../../src/main/persistence/loading-store/store.ts'
import { initDataPath } from '../../../src/main/persistence/loading-store/user-data-path.ts'
import { profileStateDatabaseFile } from '../../../src/main/persistence/profile-state/profile-state-database.ts'
import { ProfileStateSqliteAuthority } from '../../../src/main/persistence/profile-state/profile-state-sqlite-authority.ts'
import { initQuirkyProfilePaths } from '../../../src/main/quirky-profiles/profile-storage-paths.ts'
import { startQuirkydPlugins } from '../../../src/main/quirkyd/quirkyd-plugins.ts'
import { loadAgentSessionClaimSigner } from '../../../src/main/runtime/agent-session-claim-identity.ts'
import { peekOpenedAgentSessionRecordStore } from '../../../src/main/runtime/agent-session-record-store-slot.ts'
import { QuirkyRuntimeService } from '../../../src/main/runtime/quirky-runtime.ts'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher.ts'
import { PLUGIN_METHODS } from '../../../src/main/runtime/rpc/methods/plugins.ts'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../../../src/main/runtime/rpc/methods/structured-agent-session.ts'
import { structuredAgentRoster } from '../../../src/main/runtime/structured-agent-roster.ts'
import { stopStructuredAgentSessionRuntime } from '../../../src/main/runtime/structured-agent-session-runtime.ts'

// One Quirky host as an operating system process of its own, so a script can kill it. The store,
// plugin service, chat host, journal and worker are the ones quirkyd runs; the parent process
// stands in for a client.

const PLUGIN = 'quirky.pi-durable'
const AGENT = pluginAgentId(PLUGIN, 'pi-durable')
const HOST_VERSION = '2026.1225.0'
const [directory] = process.argv.slice(2)

setAppEnvironment({
  getPath: (name) =>
    name === 'home' ? homedir() : name === 'temp' ? tmpdir() : join(directory, 'data'),
  getAppPath: () => directory,
  getVersion: () => HOST_VERSION,
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})
setSecretStore({
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text),
  decryptString: (cipher) => cipher.toString(),
  describeProtectionGap: () => null
})
mkdirSync(join(directory, 'data'), { recursive: true })
initDataPath()
initQuirkyProfilePaths()

const dataFile = join(directory, 'data', 'quirky-data.json')
const store = new Store({
  dataFile,
  profileStateAuthority: new ProfileStateSqliteAuthority(
    profileStateDatabaseFile(join(directory, 'data')),
    'ownership-cases'
  )
})
store.updateSettings({
  pluginSystemEnabled: true,
  devPluginPaths: [join(directory, 'plugin')],
  // Naming would run whichever agent CLI this computer has, signed in or not.
  nativeChatAutoName: false
})
const signer = loadAgentSessionClaimSigner(join(directory, 'data'), join(directory, 'data'))
const runtime = new QuirkyRuntimeService(store, undefined, { agentSessionClaimSigner: signer })
const dispatcher = new RpcDispatcher({
  runtime,
  methods: [...STRUCTURED_AGENT_SESSION_METHODS, ...PLUGIN_METHODS]
})
const stopPlugins = startQuirkydPlugins(store, runtime, join(directory, 'data'), HOST_VERSION)

let operations = 0
const nextOperationId = () => `${Date.now()}-${(++operations).toString(16).padStart(32, '0')}`

/** A phone paired with this host, which is what proves that a person wrote a message. */
const PERSON = {
  clientId: 'paired-credential',
  pairedDeviceId: 'phone-1',
  clientKind: 'mobile',
  caller: { kind: 'paired-device', deviceId: 'phone-1' }
}
const SCRIPT = { clientKind: 'runtime', caller: { kind: 'local-cli' } }

async function call(method, params, sender = SCRIPT) {
  const replies = []
  await dispatcher.dispatchStreaming(
    { id: nextOperationId(), authToken: 'token', method, params },
    (raw) => replies.push(JSON.parse(raw)),
    { ...sender, clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES }
  )
  return replies[0]
}
const record = (sessionId) => peekOpenedAgentSessionRecordStore()?.getRecord(sessionId) ?? null
const mutate = (method, sessionId, fields, { id, fence, sender } = {}) =>
  call(
    method,
    {
      envelope: {
        sessionId,
        clientOperationId: id ?? nextOperationId(),
        expectedRuntimeFence:
          fence === undefined ? (record(sessionId)?.lease.runtimeFence ?? null) : fence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({ method, sessionId, fields })
      },
      ...fields
    },
    sender
  )
const message = (text) => ({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })
const textOf = (body) =>
  body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

const commands = {
  async approve() {
    const reply = await call('plugins.approvals')
    const row = reply.ok && reply.result.find(({ subject }) => subject.kind === 'agent')
    if (row) {
      await call('plugins.decideApproval', {
        pluginKey: PLUGIN,
        subject: row.subject,
        reviewedFingerprint: row.fingerprint,
        decision: 'approve'
      })
    }
    return commands.isRegistered()
  },
  isRegistered: () => structuredAgentRoster.find(AGENT) !== null,
  /** What a client's first request for its tabs does. */
  openChats: () => runtime.prepareStructuredAgentSessionStartupRestoration(),
  createWorkspace() {
    const path = join(directory, 'plain-folder')
    mkdirSync(path, { recursive: true })
    const name = 'Plain folder'
    const group = store.createProjectGroup({ name, parentPath: path, createdFrom: 'manual' })
    const { id } = store.createFolderWorkspace({ projectGroupId: group.id, name })
    return `id:${folderWorkspaceKey(id)}`
  },
  create: ({ session, worktree }) =>
    mutate('agentSession.create', session, { worktree, agent: AGENT }, { fence: null }),
  send: ({ session, text, id, isPersons }) =>
    mutate(
      'agentSession.send',
      session,
      { body: message(text) },
      { id, ...(isPersons ? { sender: PERSON } : {}) }
    ),
  approveModel: (approval) => call('plugins.approveAgentModel', { pluginKey: PLUGIN, ...approval }),
  removeModel: ({ model }) => call('plugins.removeAgentModel', { pluginKey: PLUGIN, model }),
  chooseModel: ({ session, model }) =>
    mutate('agentSession.setOption', session, { key: 'model', value: model }),
  stop: ({ session, turnId }) => mutate('agentSession.cancel', session, { turnId }),
  close: ({ session }) => call('agentSession.close', { sessionId: session }),
  /** The host's own idle check, as if the chat had been quiet for as long as it asks. */
  async sweepIdle() {
    const { lifetime, sessions } = getStructuredAgentSessionHost().collaboratorsForTests()
    const { lastActivityAt } = sessions
    sessions.lastActivityAt = () => 0
    try {
      await lifetime.idleSweep.tick()
    } finally {
      sessions.lastActivityAt = lastActivityAt
    }
  },
  /** Everything a client can see of the chat, and what the host saved about who runs it. */
  async read({ session }) {
    const host = getStructuredAgentSessionHost()
    if (!host || !record(session)) {
      return null
    }
    await host.flushStreamedEvents(session)
    const { items, submissions } = await host.journalSnapshot(session)
    const { lease, providerHandleChain } = record(session)
    const messages = new Map(items.map(({ itemId, body }) => [itemId, body]))
    return {
      status: host.readStatusSummary(session)?.status,
      fence: lease.runtimeFence,
      worker: lease.ownerProcess?.pid ?? null,
      database: providerHandleChain.at(-1)?.handle.nativeId ?? null,
      turns: items.flatMap(({ body }) => readAgentJournalTurn(body) ?? []),
      submissions: submissions.map((sent) => ({
        id: sent.clientMessageId,
        state: sent.dispatchState,
        text: textOf(messages.get(`quirky:${sent.clientMessageId}`) ?? { blocks: [] })
      })),
      rows: items.flatMap(({ body }) => {
        if (body?.kind === 'message') {
          return [[body.role, textOf(body)]]
        }
        if (body?.kind === 'tool-call') {
          return [['tool', `${body.name} ${agentJournalToolCallLifecycle(body)}`]]
        }
        if (body?.kind === 'approval') {
          return [['card', `${body.title} ${body.resolution.state}`]]
        }
        return body?.kind === 'status' ? [['status', body.text]] : []
      })
    }
  },
  saveSettings: () => store.flushOrThrow(),
  async quit() {
    await stopStructuredAgentSessionRuntime()
    await stopPlugins()
    // No settings are saved here: `saveSettings` did, and a second host may have saved them since.
    setImmediate(() => process.exit(0))
  }
}

process.on('message', ({ id, command, input }) => {
  Promise.resolve()
    .then(() => commands[command](input ?? {}))
    .then(
      (result) => process.send({ id, result }),
      (error) => process.send({ id, error: String(error?.stack ?? error) })
    )
})
process.send({ ready: true })
