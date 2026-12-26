// Drives a headless Quirky host in its own process, so a check can kill it, restart it over the same
// state, and read what the real Pi-Bolt sends to a stand-in model.

import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import {
  QUIRKYD_BUNDLE_PLUGINS,
  QUIRKYD_CHILD_ENTRY_POINTS,
  QUIRKYD_COMMONJS_MODULE_OPTIONS,
  QUIRKYD_EXTERNAL_MODULES,
  quirkydChildOutputFilename
} from '../quirkyd-entry-build.mjs'
import { commitAll, eventually, STANDIN_KEY } from './harness-bridge-host.mjs'
import { STANDIN_MODEL_ID } from './probe-run.mjs'
import { startStandin } from './standin-model.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const PLUGIN = 'quirky.pi-bolt'
const SERVER_SOURCE = `
export { installQuirkydHostAdapters } from './src/main/quirkyd/quirkyd-host-adapters'
export { createQuirkydProfileStateStartup } from './src/main/quirkyd/quirkyd-profile-state-startup'
export { startQuirkydPlugins } from './src/main/quirkyd/quirkyd-plugins'
export { publishHeadlessRuntimeGraph } from './src/main/runtime/headless-runtime-graph'
export { QuirkyRuntimeService } from './src/main/runtime/quirky-runtime'
export { RpcDispatcher } from './src/main/runtime/rpc/dispatcher'
export { PLUGIN_METHODS } from './src/main/runtime/rpc/methods/plugins'
export { STRUCTURED_AGENT_SESSION_METHODS } from './src/main/runtime/rpc/methods/structured-agent-session'
export { structuredAgentRoster } from './src/main/runtime/structured-agent-roster'
export { peekOpenedAgentSessionRecordStore } from './src/main/runtime/agent-session-record-store-slot'
export { stopStructuredAgentSessionRuntime } from './src/main/runtime/structured-agent-session-runtime'
export { getStructuredAgentSessionHost } from './src/main/native-chat/agent-session-wire/structured-agent-session-registry'
export { FreshStartRecords } from './src/main/native-chat/fresh-start/fresh-start-records'
export { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from './src/shared/electron-remote-runtime-client-capabilities'
export { folderWorkspaceKey } from './src/shared/workspace-scope'
export { pluginAgentId } from './src/shared/plugins/plugin-agent-id'
export { packPlugin } from './src/cli/plugin-build'
export { structuredAgentSessionPayloadFingerprint, createStructuredAgentSessionOperationId } from './src/shared/structured-agent-session-mutation'
export { readAgentJournalTurn } from './src/shared/agent-session-turn-record'
`

/** The programs and threads the server starts from beside its bundle, as far as a chat needs them. */
const CHILDREN = ['pluginHost', 'writer', 'backup', 'keyedJsonCacheWorker']

/** The server's own code as one bundle in `folder`, with its children beside it. */
export async function buildChatServer(folder) {
  const outfile = path.join(folder, 'server.cjs')
  const options = {
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    nodePaths: [path.join(ROOT, 'node_modules')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: QUIRKYD_EXTERNAL_MODULES,
    plugins: QUIRKYD_BUNDLE_PLUGINS,
    logLevel: 'error'
  }
  await Promise.all([
    build({
      ...options,
      stdin: { contents: SERVER_SOURCE, resolveDir: ROOT, loader: 'ts' },
      outfile
    }),
    ...CHILDREN.map((child) => {
      const entry = QUIRKYD_CHILD_ENTRY_POINTS[child]
      return build({
        ...options,
        entryPoints: [path.join(ROOT, entry)],
        outfile: path.join(folder, quirkydChildOutputFilename(entry))
      })
    })
  ])
  return outfile
}

/** Who calls, as the server's own transports name them. */
export const CALLERS = {
  desktop: { clientKind: 'runtime', caller: { kind: 'desktop' } },
  phone: {
    clientId: 'paired-credential',
    pairedDeviceId: 'phone-1',
    clientKind: 'mobile',
    caller: { kind: 'paired-device', deviceId: 'phone-1' }
  },
  /** The command line on the server's own computer. */
  commandLine: { clientKind: 'runtime', caller: { kind: 'local-cli' } }
}

/** A Pi-Bolt chat server with its workspace, a stand-in model and the plugin as it ships.
 *  `git` makes the workspace a repository's own checkout instead of a plain folder. */
export async function openChatServer(
  host,
  { bundle, command, plugin, reply, files = {}, git = false, model: modelTraits, modules }
) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-chat-server-')))
  const folder = (name) => {
    mkdirSync(path.join(root, name), { recursive: true })
    return path.join(root, name)
  }
  const [agentDir, bin, project, state] = ['agent', 'bin', 'project', 'state'].map(folder)
  const standin = await startStandin(reply)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, name)), { recursive: true })
    writeFileSync(path.join(project, name), content)
  }
  if (git) {
    commitAll(project, 'init')
  }
  const program = path.join(bin, 'pi-bolt')
  writeFileSync(program, `#!/bin/sh\nexec '${command}' "$@"\n`)
  chmodSync(program, 0o755)
  writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'standin', defaultModel: STANDIN_MODEL_ID })
  )
  const model = {
    id: STANDIN_MODEL_ID,
    name: 'Stand-in',
    contextWindow: 200_000,
    maxTokens: 8192,
    ...modelTraits
  }
  writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        standin: {
          baseUrl: standin.url,
          apiKey: STANDIN_KEY,
          api: 'anthropic-messages',
          models: [model]
        }
      }
    })
  )

  const agent = host.pluginAgentId(PLUGIN, 'pi-bolt')
  const log = []
  let server = null
  let worktree = null

  const ask = (message) => {
    const { process: child, waiting } = server
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      waiting.set(id, { resolve, reject })
      child.send({ id, ...message })
    })
  }
  const rpc = (method, params, as = CALLERS.desktop) => ask({ method, params, as })
  const answered = async (method, params, as) => {
    const reply = await rpc(method, params, as)
    assert.equal(reply?.ok, true, `${method}: ${JSON.stringify(reply)}`)
    return reply.result
  }
  const newOperationId = () => host.createStructuredAgentSessionOperationId(randomUUID)
  const mutation = async (method, sessionId, fields, { id = newOperationId(), fence } = {}) => ({
    envelope: {
      sessionId,
      clientOperationId: id,
      expectedRuntimeFence:
        fence === undefined ? ((await ask({ part: 'record', sessionId }))?.fence ?? null) : fence,
      payloadFingerprint: host.structuredAgentSessionPayloadFingerprint({
        method,
        sessionId,
        fields
      })
    },
    ...fields
  })
  const mutate = async (method, sessionId, fields, options = {}) =>
    answered(method, await mutation(method, sessionId, fields, options), options.as)

  const approvals = () => answered('plugins.approvals', { extensions: true }, CALLERS.commandLine)
  const approve = async (kind, choice = {}) => {
    const row = await eventually(`the plugin's ${kind} approval`, async () =>
      (await approvals()).find(({ subject }) => subject.kind === kind)
    )
    if (row.state !== 'approved') {
      await answered(
        'plugins.decideApproval',
        {
          pluginKey: PLUGIN,
          subject: row.subject,
          reviewedFingerprint: row.fingerprint,
          decision: 'approve',
          ...choice
        },
        CALLERS.commandLine
      )
    }
  }

  const chat = {
    host,
    log,
    agent,
    project,
    requests: standin.requests,
    rpc,
    answered,
    mutate,
    mutation,
    newOperationId,
    /** Starts the server over what the last one stored; `killAt` ends it at that step. */
    async start({ killAt } = {}) {
      const child = fork(
        path.join(import.meta.dirname, 'chat-server-process.mjs'),
        [JSON.stringify({ bundle, state, plugin, killAt })],
        {
          cwd: root,
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: root,
            PI_CODING_AGENT_DIR: agentDir,
            PI_OFFLINE: '1',
            NODE_PATH: path.join(ROOT, 'node_modules')
          },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc']
        }
      )
      const waiting = new Map()
      const { promise: exited, resolve: onExit } = Promise.withResolvers()
      const { promise: ready, resolve: onReady, reject: onDead } = Promise.withResolvers()
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (data) => log.push(String(data).trimEnd()))
      }
      child.on('message', ({ id, value, error, ready: isReady }) => {
        if (isReady) {
          onReady()
          return
        }
        const { resolve, reject } = waiting.get(id)
        waiting.delete(id)
        if (error) {
          reject(new Error(error))
        } else {
          resolve(value)
        }
      })
      child.on('exit', (code, signal) => {
        const gone = new Error(`the server ended: ${code ?? signal}\n${log.slice(-20).join('\n')}`)
        onDead(gone)
        waiting.forEach(({ reject }) => reject(gone))
        onExit(signal ?? code)
      })
      server = { process: child, waiting, exited }
      await ready
      await approve('agent')
      await approve('extension', { modules, allowUntested: true })
      await eventually('the agent', () => ask({ part: 'agentRegistered', agent }))
      worktree = await ask({ part: git ? 'gitWorkspace' : 'folderWorkspace', path: project })
      await ask({ part: 'openChats' })
      return chat
    },
    /** The signal or code this server process ended with. */
    ended: () => server.exited,
    async kill() {
      server.process.kill('SIGKILL')
      return server.exited
    },
    async stop() {
      await ask({ part: 'stop' })
      return server.exited
    },
    async create(sessionId, text) {
      await mutate(
        'agentSession.create',
        sessionId,
        {
          worktree,
          agent,
          ...(text
            ? {
                firstMessage: {
                  clientMessageId: newOperationId(),
                  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
                }
              }
            : {})
        },
        { fence: null }
      )
    },
    post: (sessionId, text, options) =>
      mutate(
        'agentSession.send',
        sessionId,
        { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] } },
        options
      ),
    rows: (sessionId) => ask({ part: 'rows', sessionId }),
    record: (sessionId) => ask({ part: 'record', sessionId }),
    chats: () => ask({ part: 'chats' }),
    bound: (sessionId, bounds) => ask({ part: 'bound', sessionId, bounds }),
    /** Deletes a chat for good. */
    purge: (sessionId) => ask({ part: 'purge', sessionId }),
    queue: (sessionId) => ask({ part: 'queue', sessionId }),
    sendQueued: (sessionId, messageId) =>
      mutate('agentSession.queuedMessageSend', sessionId, { messageId }),
    async turns(sessionId) {
      return (await chat.rows(sessionId)).flatMap(
        ({ body }) => host.readAgentJournalTurn(body) ?? []
      )
    },
    /** Waits until `count` turns of the chat have ended and none is running. */
    async settled(sessionId, count) {
      await eventually(`${count} ended turns of ${sessionId}`, async () => {
        const turns = await chat.turns(sessionId)
        return (
          turns.filter(({ state }) => state !== 'running').length >= count &&
          turns.every(({ state }) => state !== 'running')
        )
      })
    },
    async close() {
      if (server && server.process.exitCode === null && server.process.signalCode === null) {
        await chat.stop().catch(() => chat.kill())
      }
      await standin.stop()
      rmSync(root, { recursive: true, force: true })
    }
  }
  return chat
}
