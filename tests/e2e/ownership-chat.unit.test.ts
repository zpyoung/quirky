import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../src/main/native-chat/agent-session-journal/journal-host-database-test-support'
import {
  ChatOwnership,
  type ChatOwnershipDeps
} from '../../src/main/native-chat/change-ownership/chat-ownership'
import { workspaceTree } from '../../src/main/native-chat/delegation/delegated-copies'
import { HarnessBridgeRecords } from '../../src/main/pi/harness-bridge/harness-bridge-records'
import {
  ownershipHost,
  PROJECT,
  type OwnershipHost,
  type Tree
} from './helpers/ownership-plugin-host'

const RECONCILE = 'plugins/issues/src/workflows/workflow-launch-reconcile.ts'
const PILOT = 'plugins/issues/src/ui/panel.ts'
const NOTES = 'plugins/notes/src/notes.ts'
const DOMAINS = ['issues', 'pipelines', 'workstreams', 'notes']

let host: OwnershipHost
let tree: Tree
let records: HarnessBridgeRecords
let plugin: 'granted' | 'taken away' | 'broken' | 'fails to check'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 24, 9) })
  plugin = 'granted'
  host = await ownershipHost()
  tree = await host.worktree('owned')
  records = new HarnessBridgeRecords(() => openTestJournalHostDatabase(host.directory))
  const domains = DOMAINS.map((id) => ({
    id,
    label: `${id[0]?.toUpperCase()}${id.slice(1)}`,
    roots: [`plugins/${id}/`],
    contracts: [`plugins/${id}/src/contracts/`]
  }))
  await host.adoptMap(tree, { domains })
  await host.finishPilot(tree, PILOT)
  for (const id of DOMAINS) {
    await host.act({ action: 'domain.owner', domain: id, agent: 'claude' })
  }
  await host.act({ action: 'consultation.set', automatic: true })
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  await host.workstream(tree)
})
afterEach(() => {
  closeTestJournalHostDatabases()
  host.close()
  vi.useRealTimers()
})

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const change = (path: string) => appendFileSync(join(tree.path, path), 'changed\n')
const asked = () => host.launches.map(({ title }) => title).sort()

/** A chat as its host opens it, also after a restart: what it knew is only in the records. */
function openChat(deps: Partial<ChatOwnershipDeps> = {}): ChatOwnership {
  const workspace = `worktree:${tree.id}`
  const session = 'chat-1'
  return new ChatOwnership({
    source: () => ({
      standing: async () => {
        if (plugin === 'broken') {
          throw new Error('The plugins could not be read')
        }
        return plugin !== 'taken away'
          ? {
              status: 'ready',
              plugin: { pluginKey: 'quirky.ownership', generation: 'current', projectKey: PROJECT }
            }
          : { status: 'unavailable', reason: 'not-granted' }
      },
      call: async (_chat, _plugin, action, input) => {
        if (plugin === 'fails to check' && action === 'ownership_check') {
          return { status: 'failed', code: 'plugin_failed' }
        }
        const answer = await host.call(action, input, { agent: 'chat', session, workspace })
        return answer.ok
          ? { status: 'ok', value: answer.value }
          : { status: 'failed', code: answer.code }
      }
    }),
    chat: { host: 'local', workspace: tree.id, workspaceKind: 'git-worktree', session },
    workspaceId: workspace,
    folder: async () => tree.path,
    workspaceFolder: async () => tree.path,
    files: async () => (await workspaceTree(tree.path)).tree,
    isWorking: () => false,
    isUntouched: () => true,
    recheck: () => {},
    delegation: () => null,
    records,
    logger: { warn: () => {}, error: () => {} },
    ...deps
  })
}

/** What holds the work once the files are read and the questions about them are sent. */
async function holds(chat: ChatOwnership) {
  for (let round = 0; round < 2; round += 1) {
    later(1)
    await chat.held()
    // It waits for whatever `held` left running.
    await chat.status()
  }
  const items = await chat.held()
  return Object.fromEntries(items.map(({ id, status, reason }) => [id, reason ?? status]))
}

const openChange = z.object({ change: z.object({ changeId: z.string() }) })
/** The answer of the agent that was started for the area. */
async function answers(domain: string, outcome: string) {
  const asking = { workspaceId: `worktree:${tree.id}`, paths: [NOTES] }
  const { change: open } = openChange.parse(await host.value('ownership_targets', asking))
  const { domains } = await host.review('ownership_status', { changeId: open.changeId })
  const consultationId = domains.find((each) => each.domain === domain)?.consultation?.id
  const owner = host.agent(`${domain}-owner-session`, `worktree:${tree.id}`)
  expect(await host.call('ownership_answer', { consultationId, outcome }, owner)).toMatchObject({
    ok: true
  })
}

it('holds an area until its owner agrees to the very files, and again after an edit nobody told it of', async () => {
  const chat = openChat()
  await chat.available()
  expect(await holds(chat)).toEqual({})

  change(RECONCILE)
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  await answers('issues', 'approve')
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'passed' })
  expect(asked()).toEqual(['Issues owner'])

  change(RECONCILE)
  change(NOTES)
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  expect(asked()).toEqual(['Issues owner', 'Issues owner', 'Notes owner'])
  chat.stop()
})

it('keeps a remote host chat held across a restart, and re-asks only its owner after an unseen edit', async () => {
  const chat = openChat({
    chat: {
      host: 'remote-owner-1',
      workspace: tree.id,
      workspaceKind: 'git-worktree',
      session: 'chat-1'
    }
  })
  await chat.available()
  change(RECONCILE)
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  expect(asked()).toEqual(['Issues owner'])
  chat.stop()

  await host.restart()
  const reopened = openChat({
    chat: {
      host: 'remote-owner-1',
      workspace: tree.id,
      workspaceKind: 'git-worktree',
      session: 'chat-1'
    }
  })
  expect(await holds(reopened)).toEqual({ 'ownership:issues': 'ownership_waiting' })

  await answers('issues', 'approve')
  expect(await holds(reopened)).toEqual({ 'ownership:issues': 'passed' })
  change(RECONCILE)
  expect(await holds(reopened)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  expect(asked()).toEqual(['Issues owner', 'Issues owner'])
  reopened.stop()
})
it('asks nobody twice when Quirky exits before it notes that it asked', async () => {
  let isGone = false
  const before = openChat({
    records: {
      remember: (...noted) => (isGone ? undefined : records.remember(...noted)),
      eventPayloads: (...wanted) => records.eventPayloads(...wanted)
    }
  })
  await before.available()
  const { launches } = host
  const push = launches.push.bind(launches)
  launches.push = (...started) => {
    isGone = true
    return push(...started)
  }
  const planned = {
    title: 'Resume a lost launch',
    changes: [{ paths: [RECONCILE], behavior: null, newMechanism: null }]
  }
  await before.plan(planned)
  expect(isGone).toBe(true)
  before.stop()

  await host.restart()
  const after = openChat()
  const waiting = 'its owner was asked and hasn’t answered yet'
  expect((await after.status()).text).toContain(waiting)
  expect((await after.plan(planned)).text).toContain(waiting)
  expect(asked()).toEqual(['Issues owner'])
  after.stop()
})

it('holds nothing once a person takes the plugin away, but does while the plugin fails', async () => {
  const chat = openChat()
  await chat.available()
  change(RECONCILE)
  await holds(chat)

  plugin = 'broken'
  expect(await chat.held()).toMatchObject([
    { id: 'ownership:issues', reason: 'ownership_being_read' }
  ])
  plugin = 'taken away'
  expect(await chat.held()).toEqual([])
  plugin = 'granted'
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  chat.stop()
})

it('holds work of unknown owners until the plugin says that nothing here needs a decision', async () => {
  const chat = openChat()
  await chat.available()
  change(RECONCILE)
  plugin = 'fails to check'
  expect(await holds(chat)).toEqual({ 'ownership:*': 'ownership_unreadable' })

  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: false })
  await chat.target(RECONCILE, null)
  expect(await holds(chat)).toEqual({})
  chat.stop()
})

it('holds what the agent may have changed before anybody could look', async () => {
  change(RECONCILE)
  const chat = openChat({ isUntouched: () => false })
  await chat.available()
  expect(await holds(chat)).toEqual({ 'ownership:issues': 'ownership_waiting' })
  chat.stop()
})

it('sends no more questions in a day than a chat may', async () => {
  const chat = openChat()
  await chat.available()
  change(RECONCILE)
  await holds(chat)
  let sent = 1
  while ((await chat.ask('issues', 'Please look again.')).status === 'ok') {
    sent += 1
    expect(sent).toBeLessThan(20)
  }
  expect(sent).toBe(12)
  later(25 * 60)
  expect(await chat.ask('issues', null)).toMatchObject({ status: 'ok' })
  chat.stop()
})

it('leaves an area to specialists only where they work in copies, and counts only what they left', async () => {
  const alone = openChat()
  await alone.available()
  await alone.target(RECONCILE, null)
  expect(await alone.exclusive('issues')).toMatchObject({ status: 'refused' })
  await alone.status()
  alone.stop()

  const start = await workspaceTree(tree.path)
  const left = { base: start.tree, tree: start.tree, files: [RECONCILE], patch: null }
  const chat = openChat({
    delegation: () => ({
      isolated: () => workspaceTree(tree.path),
      proposals: () => [left]
    })
  })
  await chat.target(RECONCILE, null)
  expect(await chat.exclusive('issues')).toMatchObject({ status: 'ok' })
  change(RECONCILE)
  expect(await holds(chat)).toMatchObject({
    'ownership:exclusive:issues': 'ownership_outside_delegation'
  })
  // A specialist's copy starts with that change in it, and so does what it hands back.
  left.base = (await workspaceTree(tree.path)).tree
  change(RECONCILE)
  left.tree = (await workspaceTree(tree.path)).tree
  expect(await holds(chat)).toMatchObject({
    'ownership:exclusive:issues': 'ownership_outside_delegation'
  })
  plugin = 'broken'
  expect(await chat.held()).toContainEqual(
    expect.objectContaining({ id: 'ownership:exclusive:issues', reason: 'ownership_being_read' })
  )
  plugin = 'granted'
  left.base = start.tree
  later(1)
  change(NOTES)
  expect(await holds(chat)).toMatchObject({ 'ownership:exclusive:issues': 'passed' })
  chat.stop()
})

it('finds the owner of a file that a chat names from a folder inside the workspace', async () => {
  const chat = openChat({ folder: async () => join(tree.path, 'plugins/issues') })
  const news = await chat.target('src/workflows/workflow-launch-reconcile.ts', null)
  expect(JSON.stringify(news)).toContain('Issues')
  chat.stop()
})

it('looks owners up without asking them, and asks only the areas a chat names', async () => {
  const workspaceId = `worktree:${tree.id}`
  const targets = await host.value('ownership_targets', { workspaceId, paths: [RECONCILE] })
  expect(targets).toMatchObject({ domains: [{ domain: 'issues' }], change: null })
  const files = [RECONCILE, 'plugins/pipelines/src/engine/run-store.ts', NOTES]
  const changes = files.map((path, at) => ({
    id: `part-${at}`,
    behavior: null,
    paths: [path],
    contracts: [],
    newMechanism: null
  }))
  const { changeId } = await host.review('ownership_plan', {
    title: 'Three areas',
    workspaceId,
    changes,
    consult: false
  })
  await host.value('ownership_status', { changeId })
  expect(asked()).toEqual([])
  await host.value('ownership_consult', { changeId, domains: ['issues', 'pipelines'] })
  expect(asked()).toEqual(['Issues owner', 'Pipelines owner'])
})
