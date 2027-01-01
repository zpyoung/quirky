import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setSecretStore } from '../../../src/shared/secret-store.ts'
import {
  openProviderTimelineRig,
  SESSION
} from '../../../src/main/native-chat/agent-session-timeline/provider-timeline-assembler-test-support.ts'
import {
  PiDurableModelAccess,
  piDurableSpendKey
} from '../../../src/main/pi-durable/durable-model-access.ts'
import { piDurablePersonMessages } from '../../../src/main/pi-durable/durable-person-messages.ts'
import { PiDurableSessionAdapter } from '../../../src/main/pi-durable/durable-session-adapter.ts'
import { piDurableSessionToolDeps } from '../../../src/main/pi-durable/durable-runtime-registration.ts'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../../../src/main/native-chat/agent-session-journal/journal-host-database-test-support.ts'
import { piDurableChildAuthorizedFor } from '../../../src/main/pi-durable/durable-child-ledger.ts'
import { PRACTICE_MODEL_ID } from '../../../src/main/pi-durable/durable-model-access.ts'
import {
  piDurableHome,
  piDurableSessionStorage
} from '../../../src/main/pi-durable/durable-session-storage.ts'
import { piDurableWorkerEnvironment } from '../../../src/main/pi-durable/durable-worker-launch.ts'
import { SHIPPED_WORKER } from './worker-process.mjs'

export const AGENT = 'plugin:quirky.pi-durable/pi-durable'
const FENCE = 1
const RETRY_DELAY_MS = 20
const WAIT_MS = 20_000

/** Reversible and marked, so a key found outside it is a leak and one inside it is not. */
const sealed = (text) => Buffer.from(text, 'utf8').map((byte) => byte ^ 0xa5)
export function installStandInSecretStore() {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: sealed,
    decryptString: (cipher) => Buffer.from(cipher.map((byte) => byte ^ 0xa5)).toString('utf8'),
    describeProtectionGap: () => null
  })
}

export async function eventually(read, check, what) {
  const deadline = Date.now() + WAIT_MS
  let value
  while (Date.now() < deadline) {
    value = await read()
    if (check(value)) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value)}`)
}

/** Hands over every token the host makes for a worker, so a case can look for them afterwards. */
function collectTokens(access, onToken) {
  const watched = new Set()
  const openProvider = access.openProvider.bind(access)
  access.openProvider = () => {
    const provider = openProvider()
    const { relay, ledger } = provider
    if (!watched.has(relay)) {
      watched.add(relay)
      const [issue, mintGrant] = [relay.issue.bind(relay), ledger.mintGrant.bind(ledger)]
      relay.issue = async (grant) => {
        const route = await issue(grant)
        onToken(route.token)
        return route
      }
      ledger.mintGrant = (grant) => {
        const minted = mintGrant(grant)
        if ('token' in minted) {
          onToken(minted.token)
        }
        return minted
      }
    }
    return provider
  }
}

/** A provider with a fixed address goes to the stand-in named for it, and nothing leaves loopback. */
function keepOnLoopback(approvals, standIns) {
  const authorize = approvals.authorize.bind(approvals)
  approvals.authorize = (approved) => {
    const upstream = authorize(approved)
    const standIn = standIns.get(approved.connection.provider)
    const url = standIn ? new URL(upstream.url.pathname, standIn) : upstream.url
    if (url.hostname !== '127.0.0.1') {
      throw new Error(`${url.host} is not a stand-in`)
    }
    return { ...upstream, url }
  }
}

/**
 * One execution host: Quirky's own approvals, relay, spending record, adapter and journal, driving
 * the worker the plugin ships. Only the operating system's key store and the providers stand in.
 */
export async function openApprovedModelHost(stateDirectory, { logs, onToken }) {
  const access = new PiDurableModelAccess(stateDirectory)
  access.retryDelayMs = RETRY_DELAY_MS
  collectTokens(access, onToken)
  const standIns = new Map()
  keepOnLoopback(access.approvals, standIns)
  const lifecycle = []
  const rig = await openProviderTimelineRig()
  const log = (message, details) =>
    logs.push(`${message} ${details?.error?.stack ?? JSON.stringify(details ?? null)}`)
  const home = piDurableHome(stateDirectory)
  let link = null
  let storage = null
  let messages = 0
  const resolveLaunch = async () => {
    const env = piDurableWorkerEnvironment()
    storage = piDurableSessionStorage(home, SESSION, link?.handle.nativeId ?? null)
    return {
      program: { path: SHIPPED_WORKER, args: [], start: async (_path, start) => start() },
      storage,
      previous: link,
      cwd: stateDirectory,
      env,
      envToDelete: Object.keys(process.env).filter((name) => !Object.hasOwn(env, name))
    }
  }
  // Real scoped tools and ledger: admission is genuine here, never bypassed, so a
  // child conversation is authorized as a delegate of its parent turn.
  const journalDirectory = join(stateDirectory, 'approved-journal')
  const journalDatabase = openTestJournalHostDatabase(journalDirectory)
  const tools = piDurableSessionToolDeps(
    {
      deps: {
        resolveWorkspacePath: async () => stateDirectory,
        resolveWorkspaceProject: async () => ({ key: 'folder:workspace-1' }),
        hostId: 'local',
        logger: { warn: log, error: log }
      },
      store: {
        getRecord: () => ({
          location: { workspaceId: 'workspace-1' },
          options: { model: 'test/paid-model' }
        })
      },
      host: () => null,
      journalDatabase
    },
    'quirky.pi-durable',
    {
      childBoundMicros: () =>
        piDurableChildAuthorizedFor(
          'test/paid-model',
          PRACTICE_MODEL_ID,
          access
            .summary(AGENT, 'Pi Durable')
            .spending.flatMap((entry) =>
              entry.limitMicros === null ? [] : [Math.max(0, entry.limitMicros - entry.usedMicros)]
            )
        )
    }
  )
  const adapter = new PiDurableSessionAdapter({
    profile: { agent: AGENT, displayName: 'Pi Durable', clearProgram: async () => null },
    models: access,
    tools,
    chosenModel: () => null,
    logger: { debug: log, info: log, warn: log, error: log },
    resolveLaunch,
    readConversation: () => link,
    host: { hostId: 'local', profileId: 'prototype' },
    readFence: () => FENCE,
    explain: (_sessionId, _fence, why) => log('cannot go on', why),
    mayGoOnUnattended: () => false,
    queuedCards: async () => [],
    onLifecycle: ({ type, cause }) => lifecycle.push(`${type}: ${cause}`),
    onSettledLate: () => {}
  })
  const identity = {
    sessionId: SESSION,
    workspaceId: 'workspace-1',
    hostId: 'local',
    agent: AGENT,
    providerHandle: null
  }
  let workerPid = null
  const live = { sessionId: SESSION, fence: FENCE }
  const host = {
    access,
    adapter,
    logs,
    stateDirectory,
    /** What the adapter told its host about each worker. */
    lifecycle,
    standIn: (provider, url) => standIns.set(provider, url),
    rows: () => rig.rows(),
    folder: () => storage.directory,
    async open() {
      const acquired = await adapter.acquire({
        identity,
        fence: FENCE,
        spawnToken: crypto.randomUUID(),
        events: rig.eventSink
      })
      workerPid = acquired.process.pid
      const opened = await adapter.open({
        ...live,
        acquisitionGeneration: acquired.acquisitionGeneration,
        signal: new AbortController().signal
      })
      link = opened.link
    },
    killWorker: () => process.kill(workerPid, 'SIGKILL'),
    approve: (request) =>
      access.approve(AGENT, 'Pi Durable', {
        pluginKey: 'quirky.pi-durable',
        efforts: ['low', 'high'],
        contextWindow: 100_000,
        maxOutputTokens: 4_096,
        ...request
      }),
    remove: (id) => access.remove(AGENT, 'Pi Durable', id),
    /** `writer` is who the host saw send it: a person, or anything else. */
    async send(text, { model, effort, id = `message-${(messages += 1)}`, writer = 'person' } = {}) {
      piDurablePersonMessages.note(SESSION, id, writer === 'person')
      const outcome = await adapter.dispatch({
        ...live,
        clientMessageId: id,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
        ...(model ? { executionOptions: { model, ...(effort ? { effort } : {}) } } : {})
      })
      return { id, ...outcome }
    },
    /** Sends, and waits for the run it starts to end. */
    async ask(text, options) {
      const before = (await rig.turns()).length
      const sent = await host.send(text, options)
      if (sent.state !== 'accepted') {
        return { ...sent, state: 'refused' }
      }
      const turns = await eventually(
        rig.turns,
        (all) => all.length > before && all.every(({ state }) => state !== 'running'),
        `an end to "${text}"`
      )
      return turns.at(-1)
    },
    async requests() {
      try {
        const text = await readFile(join(storage.directory, 'model-requests.jsonl'), 'utf8')
        return text
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      } catch (error) {
        if (error.code === 'ENOENT') {
          return []
        }
        throw error
      }
    },
    /** Quirky's own estimate for the agent today, settled and held. */
    spent() {
      const ledger = access.openProvider()
      try {
        const [day] = ledger.ledger.totals(piDurableSpendKey(AGENT))
        return { settledMicros: day.settledMicros, projectedMicros: day.projectedMicros }
      } finally {
        void access.closeProvider(ledger)
      }
    },
    async close() {
      try {
        await adapter.closeSession(SESSION).catch((error) => {
          // The program is gone; Quirky only says it did not look at what the program had started.
          if (error.name !== 'AgentSessionAcquisitionRootExitObservedError') {
            throw error
          }
        })
        await adapter.drainObservedExits()
        adapter.acknowledgeSessionRelease(SESSION)
      } finally {
        closeTestJournalHostDatabase(journalDirectory)
      }
    }
  }
  try {
    await host.open()
  } catch (error) {
    closeTestJournalHostDatabase(journalDirectory)
    throw error
  }
  return host
}
