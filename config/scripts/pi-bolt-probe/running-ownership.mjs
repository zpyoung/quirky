// The packed Ownership and Workstreams plugins in the app's own plugin service, over real checkouts.
// Only the agents that would own something are played: a launch is counted, and starts nothing.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { packShippedPlugin } from './harness-bridge-host.mjs'
import { HOST_VERSION, PLUGIN_WORKSPACES, withPluginService } from './running-plugin-service.mjs'

export const OWNERSHIP = 'quirky.ownership'
const WORKSTREAMS = 'quirky.workstreams'
const DESKTOP = { kind: 'desktop', subject: 'owner' }
const CLI = { kind: 'local-cli', subject: 'cli' }
const MEET_MS = 15_000
const CLOCK = 'clock-offset'

/** Lets a check move a worker's clock on, as an owner who takes hours to answer would. */
const clocked = (
  worker
) => `import { existsSync as __exists, readFileSync as __read } from 'node:fs'
const __file = ${JSON.stringify(worker)}
const __real = Date.now
const __now = () => __real() + (__exists(__file) ? Number(__read(__file, 'utf8')) : 0)
globalThis.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [__now()])) }
  static now() { return __now() }
}
`

/** The plugins, packed once in `folder` for every case that uses them. */
export async function packOwnership(host, folder, ids = ['ownership', 'workstreams']) {
  const clock = path.join(folder, CLOCK)
  const releases = {}
  for (const id of ids) {
    const release = await packShippedPlugin(
      host,
      id,
      HOST_VERSION,
      mkdtempSync(path.join(folder, `${id}-`))
    )
    const worker = path.join(release, 'worker.mjs')
    writeFileSync(worker, clocked(clock) + readFileSync(worker, 'utf8'))
    releases[`quirky.${id}`] = release
  }
  return { releases, clock }
}

const refusesOtherCalls = (port, calls) =>
  new Proxy(calls, {
    get: (target, name) =>
      target[name] ??
      (() => {
        throw new Error(`${port}.${String(name)} isn't played here`)
      })
  })

/**
 * `use` gets the running plugins with what a person and an owner's agent do to them. `launches` are
 * the agents that were started to ask an owner something, with when each start began and ended, and
 * `workers` those that other plugins started. `options` are those of `withPluginService`.
 */
export async function withOwnership(host, { releases, clock }, use, options) {
  const launches = []
  const workers = []
  let losesReply = null
  let meeting = null
  writeFileSync(clock, '0')
  const started = new Map()
  const start = async (pluginKey, request) => {
    const launch = { pluginKey, ...request }
    const isOwner = pluginKey === OWNERSHIP
    const sessionId = isOwner ? `owner-${launches.push(launch)}` : `worker-${workers.push(launch)}`
    if (isOwner && meeting) {
      meeting.there += 1
      if (meeting.there === meeting.count) {
        meeting.resolve(true)
      }
      await meeting.promise
    }
    return {
      status: 'started',
      sessionId,
      surface: 'chat',
      agent: request.agent,
      model: null,
      startedAt: new Date().toISOString()
    }
  }
  const portsOf = ({ root, places }) => {
    const placeOf = (id) =>
      places.get(id) ?? places.get(`worktree:${id}`) ?? places.get(`folder:${id}`)
    const approvals = new host.PluginOwnerApprovalBroker()
    return {
      executionSnapshots: host.createExecutionSnapshotsHost({
        profileDirectory: root,
        resolveWorkspace: async (id) => placeOf(id) ?? null,
        countActiveSessions: () => 0
      }),
      executionLeases: new host.PluginExecutionLeaseRegistry(),
      ownerApprovals: approvals,
      ownerApprovalsPort: {},
      workspaces: refusesOtherCalls('workspaces', {
        inspect: async (_plugin, { workspaceId }) => ({
          exists: Boolean(placeOf(workspaceId)),
          reachable: true,
          activeSessions: 0
        }),
        createFolder: async (_plugin, { name }) => {
          const folder = path.join(root, 'homes', name)
          mkdirSync(folder, { recursive: true })
          return {
            status: 'created',
            workspaceId: `home-${name}`,
            hostId: 'local',
            path: folder,
            createdFiles: []
          }
        },
        readFile: async (_plugin, { workspaceId, relativePath }) => {
          const file = path.join(placeOf(workspaceId)?.path ?? '/missing', relativePath)
          if (!existsSync(file)) {
            return { found: false }
          }
          const content = readFileSync(file, 'utf8')
          return {
            found: true,
            content,
            sha256: createHash('sha256').update(content).digest('hex')
          }
        }
      }),
      sessions: {
        // Like the host's own: one operation starts one agent, however often it is sent.
        launch: async (pluginKey, request) => {
          const { operationId } = request
          started.set(operationId, started.get(operationId) ?? start(pluginKey, request))
          const result = await started.get(operationId)
          if (losesReply && pluginKey !== OWNERSHIP) {
            losesReply.resolve()
            losesReply = null
            await new Promise(() => {})
          }
          return result
        },
        agents: async () => ({
          agents: [{ id: 'claude', label: 'Claude', isDefault: true, surface: 'chat' }]
        }),
        list: async () => ({ sessions: [] }),
        send: async () => ({ status: 'sent' }),
        inspect: async () => ({
          found: true,
          state: 'active',
          workspaceId: null,
          hostId: null,
          waitingReason: null
        }),
        stop: async () => ({ stopped: true })
      },
      agentUsage: {
        session: async ({ sessionId }) => ({ sessionId, coverage: 'unavailable', samples: [] })
      }
    }
  }
  await withPluginService(
    host,
    releases,
    portsOf,
    async (running) => {
      const { service } = running
      const project = PLUGIN_WORKSPACES['git-worktree'].grant
      const invoke = (command, input, caller, ...agent) =>
        service.invokeCommand(OWNERSHIP, command, input, caller, ...agent)
      /** A tool call from a terminal; `as` is the agent that Quirky found running there. */
      const callAs = (as, name, input, projectKey = project) =>
        invoke('tools.dispatch', { method: 'call', projectKey, name, input }, CLI, () => as)
      const call = async (name, input, projectKey) => {
        const answer = await callAs(null, name, input, projectKey)
        assert.ok(answer.ok, JSON.stringify(answer))
        return answer.value
      }
      const act = async (change, projectKey = project) => {
        const done = await invoke('panel.action', { projectKey, change }, DESKTOP)
        assert.ok(done.ok, JSON.stringify(done))
        return done.value
      }
      const inWorkstreams = async (name, input, projectKey = project) => {
        const done = await service.invokeCommand(
          WORKSTREAMS,
          'tools.dispatch',
          { method: 'call', projectKey, name, input },
          CLI
        )
        assert.ok(done.ok, JSON.stringify(done))
        return done.value
      }
      /** The agent that was started to answer for a domain. */
      const ownerOf = (domain, worktreeId) => ({
        agent: 'claude',
        worktreeId,
        terminalHandle: `terminal-${domain}`,
        processIncarnation: `${domain}-1`,
        sessionId: `owner-of-${domain}`
      })
      await use({
        ...running,
        launches,
        workers,
        /** From now on an owner's start ends once `count` have begun, which this answers. Owners started
         *  one after another never meet. */
        ownersMeet(count) {
          meeting = { ...Promise.withResolvers(), count, there: 0 }
          setTimeout(meeting.resolve, MEET_MS, false).unref()
          return meeting.promise
        },
        /** The next worker starts, and whoever asked never hears of it. Resolves once it has started. */
        loseNextReply() {
          losesReply = Promise.withResolvers()
          return losesReply.promise
        },
        /** What a person does in a plugin's panel. */
        inPanel: (pluginKey, command, input) =>
          service.invokeCommand(pluginKey, command, input, DESKTOP),
        /** The titles say whose agent was started. */
        asked: () => launches.map(({ title }) => title),
        call,
        callAs,
        act,
        ownerOf,
        inWorkstreams,
        /** The person's answer in Workstreams, the only place they are asked. */
        async answerAsPerson(workstreamId, decisionId, answer) {
          const done = await service.invokeCommand(
            WORKSTREAMS,
            'panel.action',
            {
              projectKey: project,
              action: 'decision.answer',
              payload: { workstreamId, decisionId, text: null, ...answer }
            },
            DESKTOP
          )
          assert.ok(done.ok, JSON.stringify(done))
        },
        panel: (projectKey = project) => invoke('panel.read', { projectKey }, DESKTOP),
        /** The plugins' clock from now on, in minutes ahead of ours. */
        setAhead: (minutes) => writeFileSync(clock, String(minutes * 60_000)),
        /** What the plugin's own job does each minute, which waits for our clock. */
        follow: (changeId) => call('ownership_consult', { changeId, domains: ['notes'] })
      })
    },
    options
  )
}
