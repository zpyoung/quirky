// A Pi-Bolt chat that may delegate, on the whole session host with its consults, and a stand-in model
// that plays the lead and every specialist by the plan its message holds.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { STANDIN_MODEL_ID } from './probe-run.mjs'
import { onRealHost } from './real-session-host.mjs'

const PLAN = /PLAN:([A-Za-z0-9+/=]+)/g
/** Only a message to a specialist says this. */
const TASK_WORDS = 'delegated one bounded task to you'

/** The replies of whoever gets it, in order; the last one repeats. */
export const plan = (...steps) => `PLAN:${Buffer.from(JSON.stringify(steps)).toString('base64')}`
export const uses = (name, input) => ({ toolCalls: [{ name, input }] })
export const says = (text) => ({ text })

const blocksOf = ({ content }) =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : content
const textOf = (message) =>
  blocksOf(message)
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')

const meetings = new Map()
/** Waits until `together` have come. One of them may bring what the others reply `instead`. */
export function meet({ name, together }, instead) {
  const meeting = meetings.get(name) ?? { ...Promise.withResolvers(), there: 0 }
  meetings.set(name, meeting)
  meeting.there += 1
  meeting.instead ??= instead
  if (meeting.there === together) {
    meeting.resolve(meeting.instead)
  }
  return meeting.promise
}

/** Plays the newest plan in the conversation, one step for each answer given since. */
export async function playPlan({ body: { messages } }) {
  const at = messages.findLastIndex(
    (message) => message.role === 'user' && textOf(message).includes('PLAN:')
  )
  if (at === -1) {
    return says('Nothing to do.')
  }
  const steps = JSON.parse(
    Buffer.from([...textOf(messages[at]).matchAll(PLAN)].at(-1)[1], 'base64').toString()
  )
  const played = messages.slice(at).filter(({ role }) => role === 'assistant').length
  const step = steps[Math.min(played, steps.length - 1)]
  return (step.meeting && (await meet(step.meeting))) ?? step
}

/** What a specialist was asked, for one that is not the lead. */
export const isTask = ({ messages }) =>
  messages.some((message) => message.role === 'user' && textOf(message).includes(TASK_WORDS))
export const toolNames = ({ tools = [] }) => tools.map(({ name }) => name).toSorted()
export const toolResults = ({ messages }) =>
  messages
    .flatMap(blocksOf)
    .flatMap((block) => (block.type === 'tool_result' ? [textOf(block)] : []))
export const saidTo = ({ messages }) => messages.filter(({ role }) => role === 'user').map(textOf)

/** Whether a process is still there; one that is dead but not yet collected isn't. */
export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch (error) {
    return error.code === 'ENOENT' && process.platform !== 'linux'
  }
}

/** For `openHost`: a chat that can delegate. `budget` is how many specialists one message may use
 *  before Quirky asks the person, and `options` are those of `onRealHost`. */
export const onDelegatingHost = ({ budget = 10, ...options } = {}) =>
  onRealHost({
    ...options,
    async prepare({
      host,
      sessions,
      store,
      agent,
      agentDir,
      project,
      workspace,
      stateDirectory,
      lead
    }) {
      host.setStructuredAgentSessionHost(sessions)
      host.setAppEnvironment({ getPath: () => stateDirectory, isPackaged: () => false })
      host.initQuirkyProfilePaths()
      const accountHome = { variable: 'PI_CODING_AGENT_DIR', path: agentDir }
      // Quirky's own wiring makes the sessions; only what it reads of the runtime is played here.
      await host.installHostConsults({
        requireStore: () => ({
          getSettings: () => ({ consultPeers: [], consultBudgetPerMessage: budget })
        }),
        subscribeStructuredAgentAvailability: () => {},
        resolveStructuredAgentSessionLocalWorkspacePath: async () => project,
        resolveStructuredAgentSessionCreateIntent: async ({
          envelope,
          agent: picked,
          worktree
        }) => {
          assert.equal(worktree, `id:${workspace.workspaceId}`)
          return {
            envelope,
            location: { executionHostId: 'local', wslDistro: null, ...workspace },
            provider: picked,
            agent: picked,
            accountHome,
            runtimeKind: 'native'
          }
        }
      })

      const tasks = () =>
        store.listRecords().filter(({ peerOf }) => peerOf?.leadSessionId === lead && peerOf.task)
      return {
        agent,
        sessions,
        tasks,
        taskPids: () =>
          tasks().flatMap(({ lease }) => (lease.ownerProcess ? [lease.ownerProcess.pid] : [])),
        cards: async () =>
          (await sessions.journalSnapshot(lead)).items.flatMap(({ body }) =>
            body.kind === 'peer-card' ? [body] : []
          ),
        /** Everything Quirky keeps of delegated work outside the workspace. */
        keptFiles: () => {
          const folder = path.join(stateDirectory, 'delegated-tasks')
          return existsSync(folder)
            ? readdirSync(folder, { recursive: true, withFileTypes: true })
                .filter((entry) => entry.isFile())
                .map((entry) => path.join(entry.parentPath, entry.name))
            : []
        },
        view: (root) =>
          new host.DelegationLedger(() => sessions.deps.journalDatabase, Date.now).view({
            id: root,
            projectKey: `folder:${workspace.workspaceId}`
          }),
        ledger: () =>
          sessions.deps.journalDatabase.db
            .prepare("SELECT root,state,tree FROM child_trees WHERE owner='quirky:delegation'")
            .all()
            .map(({ root, state, tree }) => ({ root, state, tree: JSON.parse(tree) })),
        stopTask: ({ consultId, peerKey }) =>
          sessions.consults.stopPeer(
            { leadSessionId: lead, consultId, peerKey },
            { kind: 'owner' }
          ),
        closeLead: () => sessions.consultLifecycle.leadClosed(lead),
        /** Closes the chat as a person does, its program included. */
        closeChat: () => sessions.close(lead, 'user-close'),
        /** Asks the host to start tasks, as the lead's `delegate` does. */
        hostStarts: (request, signal = new AbortController().signal) =>
          sessions.consultLifecycle.delegationOf(lead).start(request, signal),
        readAgentFile: (name) => readFileSync(path.join(agentDir, name), 'utf8'),
        delegationOf: (sessionId) => sessions.consultLifecycle.delegationOf(sessionId),
        model: `standin/${STANDIN_MODEL_ID}`
      }
    }
  })
