import assert from 'node:assert/strict'
import { cpSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { CHECK_FOLDER, loadCorpus } from '../../harness-benchmark/task-corpus.mjs'
import { prepareSnapshots } from '../../harness-benchmark/task-snapshot.mjs'
import { eventually, WORKSPACE_IDS } from '../../pi-bolt-probe/harness-bridge-host.mjs'
import { openObservedChat, personOf, startObserve } from '../../pi-bolt-probe/observed-chat.mjs'
import { USER_EXTENSION } from '../../pi-bolt-probe/trajectory-chat.mjs'

const PAGE = 256
const REPOSITORY = WORKSPACE_IDS['git-worktree'].split('::')[0]
/** Made-up prices, so that a cost has something to add up. */
const PRICED = { cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }
/** A project that Observe can be turned on for, one for each kind of workspace. */
export const OBSERVED_PROJECTS = {
  folder: { project: `folder:${WORKSPACE_IDS.folder.slice('folder:'.length)}` },
  'git-worktree': {
    project: 'project:observed',
    catalog: async () => ({
      projects: [{ id: 'observed', sourceRepoIds: [REPOSITORY] }],
      folders: [],
      worktrees: [
        { id: WORKSPACE_IDS['git-worktree'], repoId: REPOSITORY, branch: 'refs/heads/observed' }
      ]
    })
  }
}

function readTexts(folder) {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .toSorted()
      .map((file) => [path.relative(folder, file), readFileSync(file, 'utf8')])
  )
}

/** FAB-41's pinned tasks as a chat's workspace: its files and public check, never a hidden one. */
export async function openTasks({ root, cacheFolder }) {
  const { tasks, corpusDigest } = loadCorpus()
  const snapshots = await prepareSnapshots(tasks, { root, cacheFolder })
  return {
    corpusDigest,
    taskNamed: (id) => tasks.find(({ taskId }) => taskId === id),
    filesOf(id) {
      const { [`${CHECK_FOLDER}/public.mjs`]: check, ...files } = readTexts(snapshots.get(id))
      return { ...files, [`${CHECK_FOLDER}/public.mjs`]: check }
    }
  }
}

/** The agent that every chat here runs, as a grant names it. */
export const observedAgent = (host) => host.pluginAgentId('quirky.pi-bolt', 'pi-bolt')

/** Observe, with every delivery it accepts read back as it was stored, one batch at a time. */
function recordingObserve(service, project, agent, batches) {
  let cursor
  async function readNew(collection) {
    const events = []
    for (let more = true; more;) {
      const page = await service.readAsPerson(project, agent, { collection, cursor, limit: PAGE })
      assert.equal(page.status, 'page')
      // Observe keeps what stood in a request apart from its event. A store beside it would hold both.
      events.push(
        ...page.events.map((event) =>
          Object.hasOwn(page.contexts, event.id)
            ? { ...event, context: page.contexts[event.id] }
            : event
        )
      )
      cursor = page.cursor
      more = page.more
    }
    return events
  }
  return {
    openCollection: (...args) => service.openCollection(...args),
    captureKey: (...args) => service.captureKey(...args),
    async ingest(caller, collection, delivered) {
      const receipts = await service.ingest(caller, collection, delivered)
      batches.push(await readNew(collection))
      return receipts
    }
  }
}

async function act(chat, step, script, prompt) {
  if (step.fork) {
    await chat.stop()
    cpSync(chat.project, path.join(path.dirname(chat.project), step.fork), { recursive: true })
    chat.moveTo(step.fork)
    await chat.start()
  } else if (step.compact) {
    await chat.compact()
  } else if (step.cancelAt) {
    script.push(...step.send)
    await chat.send(prompt, async () =>
      (await chat.rows()).some(
        ({ body }) =>
          body.kind === 'tool-call' && JSON.stringify(body.input).includes(step.cancelAt)
      )
    )
    await chat.cancel()
    await eventually('the end of the turn', async () =>
      (await chat.turns()).every(({ state }) => state !== 'running')
    )
  } else {
    script.push(...step.send)
    await chat.send(prompt)
  }
}

/** Pi's own summary requests carry no tools and take nothing from the script. */
export const scriptedReply =
  (script) =>
  ({ body }) =>
    body.tools?.length ? (script.shift() ?? { text: 'Nothing left to do.' }) : { text: 'Summary.' }

/** Runs one chat of the real program to its end, and tells how long each step took. */
export async function runChat(host, service, { command, workspaceKind, chat, index }) {
  const script = []
  const opened = await openObservedChat(host, service, {
    command,
    model: PRICED,
    userExtension: USER_EXTENSION,
    sessionId: `observed-${workspaceKind}-${index}`,
    worktree: workspaceKind === 'git-worktree',
    files: chat.files,
    // Little enough that a short chat has something to compact.
    keepRecentTokens: 50,
    reply: scriptedReply(script)
  })
  try {
    await opened.start()
    const stepMs = []
    for (const step of chat.acts) {
      const started = performance.now()
      await act(opened, step, script, chat.prompt ?? 'Go on.')
      stepMs.push(performance.now() - started)
    }
    assert.deepEqual(script, [], `${chat.name} left replies unused`)
    await opened.stop()
    return stepMs
  } finally {
    await opened.close()
  }
}

/** One project's history: its chats, one after the other, under one grant and so one key. */
export async function captureProject(host, { command, directory, workspaceKind, chats }) {
  const { project, catalog } = OBSERVED_PROJECTS[workspaceKind]
  const service = await startObserve(host, directory, catalog ? { catalog } : {})
  const agent = observedAgent(host)
  const person = personOf(service, agent, project)
  const batches = []
  const recorded = recordingObserve(service, project, agent, batches)
  try {
    await person.enable()
    for (const [index, chat] of chats.entries()) {
      await runChat(host, () => recorded, { command, workspaceKind, chat, index })
    }
    return { workspaceKind, chats, batches, status: await person.status() }
  } finally {
    service.stop()
  }
}
