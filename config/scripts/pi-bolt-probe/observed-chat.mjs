import assert from 'node:assert/strict'
import { openHost, shippedExtension, WORKSPACE_IDS } from './harness-bridge-host.mjs'

const FOLDER_ID = WORKSPACE_IDS.folder.slice('folder:'.length)
const LIMITS = { maxAgeDays: 14, maxBytes: 32 * 1024 * 1024 }
const HOST_ID = 'observing-host'

/** The host's own Observe over `directory`, with the folder workspace that probe chats open in. */
export async function startObserve(host, directory, { stores = [], ...deps } = {}) {
  const service = new host.TraceObservationService({
    directory,
    hostId: async () => HOST_ID,
    consentHost: async () => HOST_ID,
    catalog: async () => ({
      projects: [],
      folders: [{ id: FOLDER_ID, name: 'Probe', projectGroupId: null }],
      worktrees: []
    }),
    ...deps
  })
  for (const store of stores) {
    service.connectStore(store)
  }
  await service.start()
  return service
}

/** What a person can do with Observe for `agent` in a project, the probe's folder unless given. */
export function personOf(service, agent, project = `folder:${FOLDER_ID}`) {
  return {
    enable: ({ limits, ...settings } = {}) =>
      service.enable({
        project,
        agent,
        workspaces: null,
        branches: null,
        holdouts: [],
        exportTo: [],
        limits: { ...LIMITS, ...limits },
        ...settings
      }),
    stop: () => service.stopCollecting(project, agent),
    erase: (waitMs) => service.erase(project, agent, waitMs),
    status: async () => (await service.status(project)).scopes[0] ?? null,
    /** The first page of the history, as a person reads it. */
    page: () => service.readAsPerson(project, agent, { limit: 256 }),
    /** What the host reports of one chat, or of the whole project without one. */
    async cost(host, chat) {
      const { events, session, ...trace } = chat
        ? await service.collectedOfChat(chat.record())
        : await service.collectedAsPerson(project, agent)
      return { ...trace, ...host.traceCostReport(events, session) }
    },
    async events(collection) {
      const events = []
      let cursor
      for (;;) {
        const page = await service.readAsPerson(project, agent, { collection, cursor, limit: 256 })
        assert.equal(page.status, 'page')
        events.push(...page.events)
        if (!page.more) {
          return events
        }
        cursor = page.cursor
      }
    }
  }
}

/** A chat over the real program that `service()` may collect, wired as a running host wires it. */
export async function openObservedChat(host, service, { modules, ...options }) {
  let chat = null
  chat = await openHost(host, {
    extension: await shippedExtension(host),
    ...options,
    capabilities: {
      plugins: null,
      traces: host.observedChatCollection({ service, record: () => chat?.record() ?? null })
    }
  })
  await chat.decide('extension', {
    modules: modules ?? ['run-summary', 'trajectory'],
    allowUntested: true
  })
  return chat
}
