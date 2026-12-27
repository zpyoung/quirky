// A headless Quirky host in a process of its own, over one state directory: the server's own store,
// runtime, plugins and RPC methods, asked over IPC. `node chat-server-process.mjs <JSON>`.
// `killAt` names a stored step, as `before:markStarted`, at which the process kills itself.

import { createRequire } from 'node:module'

const { bundle, state, plugin, plugins, killAt, settings } = JSON.parse(process.argv[2])
process.env.QUIRKY_USER_DATA = state
const host = createRequire(import.meta.url)(bundle)

if (killAt) {
  const [when, step] = killAt.split(':')
  const { prototype } = host.FreshStartRecords
  const real = prototype[step]
  prototype[step] = function (...args) {
    if (when === 'before') {
      process.kill(process.pid, 'SIGKILL')
    }
    const result = real.apply(this, args)
    process.kill(process.pid, 'SIGKILL')
    return result
  }
}

host.installQuirkydHostAdapters()
const { store } = await host.createQuirkydProfileStateStartup(state)
// Naming a chat would run whichever agent program this computer has.
store.updateSettings({
  pluginSystemEnabled: true,
  devPluginPaths: plugins?.length ? plugins : [plugin],
  nativeChatAutoName: false,
  ...settings
})
const runtime = new host.QuirkyRuntimeService(store)
host.publishHeadlessRuntimeGraph(runtime)
const dispatcher = new host.RpcDispatcher({
  runtime,
  methods: [...host.STRUCTURED_AGENT_SESSION_METHODS, ...host.PLUGIN_METHODS]
})
const stopPlugins = host.startQuirkydPlugins(store, runtime, state, '2026.1224.0')

const parts = {
  /** A plain folder as a workspace, once per state directory. */
  folderWorkspace: async ({ path }) => {
    const known = store.getFolderWorkspaces().at(0)
    const id =
      known?.id ??
      store.createFolderWorkspace({
        projectGroupId: store.createProjectGroup({
          name: 'Importer',
          parentPath: path,
          createdFrom: 'manual'
        }).id,
        name: 'Importer'
      }).id
    // A server killed right after it would lose what it saves a little later.
    await store.flushPendingOrThrowAsync()
    return `id:${host.folderWorkspaceKey(id)}`
  },
  gitWorkspace: ({ path }) => {
    if (!store.getRepo('repo-1')) {
      store.addRepo({
        id: 'repo-1',
        path,
        displayName: 'Importer',
        badgeColor: 'blue',
        addedAt: 1,
        worktreeBaseRef: 'main'
      })
    }
    return `id:repo-1::${path}`
  },
  agentRegistered: ({ agent }) => host.structuredAgentRoster.find(agent) !== undefined,
  /** Opens the chats of an earlier run, as a client's first look at them does. */
  openChats: () => runtime.prepareStructuredAgentSessionStartupRestoration(),
  record: async ({ sessionId }) => {
    const records = host.peekOpenedAgentSessionRecordStore()
    const record = records?.getRecord(sessionId)
    return record
      ? {
          fence: record.lease.runtimeFence,
          pid: record.lease.ownerProcess?.pid ?? null,
          bounds: record.launchBounds ?? null
        }
      : null
  },
  /** Gives a chat the bounds that a plugin would have started it with. */
  async bound({ sessionId, bounds }) {
    await host
      .peekOpenedAgentSessionRecordStore()
      .transitionHandoff(sessionId, (record) => ({ ...record, launchBounds: bounds }))
    return null
  },
  /** Every chat this host keeps a record of. */
  chats: () =>
    host
      .peekOpenedAgentSessionRecordStore()
      .listRecords()
      .map(({ sessionId }) => sessionId),
  purge: ({ sessionId }) =>
    host.getStructuredAgentSessionHost().purgeConversation(sessionId, async () => undefined),
  rows: async ({ sessionId }) => {
    const chats = host.getStructuredAgentSessionHost()
    await chats.flushStreamedEvents(sessionId)
    return (await chats.journalSnapshot(sessionId)).items
  },
  /** What waits in a chat for the person to send it. */
  queue: async ({ sessionId }) => {
    const chats = host.getStructuredAgentSessionHost()
    await chats.journalSnapshot(sessionId)
    return chats.sessions
      .get(sessionId)
      .journal.queuedMessages.list()
      .map(({ messageId }) => messageId)
  },
  async stop() {
    await host.stopStructuredAgentSessionRuntime()
    await stopPlugins()
    await store.flushFinalOrThrowAsync()
    await store.freezeWritesAsync()
  }
}

const rpc = async ({ method, params, as }) => {
  const replies = []
  await dispatcher.dispatchStreaming(
    { id: `${Date.now()}`, authToken: 'token', method, params },
    (raw) => replies.push(JSON.parse(raw)),
    { clientCapabilities: host.ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, ...as }
  )
  return replies[0]
}

process.on('message', ({ id, part, ...asked }) => {
  void Promise.resolve()
    .then(() => (part ? parts[part](asked) : rpc(asked)))
    .then(
      (value) => process.send({ id, value: part === 'openChats' ? null : (value ?? null) }),
      (error) => process.send({ id, error: error?.stack ?? String(error) })
    )
    .then(() => part === 'stop' && process.disconnect())
})
process.send({ ready: true })
