// A Pi-Bolt chat on the whole session host, in a checkout whose code has mapped owners.

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { currentRow } from './check-plan-cases.mjs'
import { onDelegatingHost, plan, playPlan, says, toolResults, uses } from './delegating-chat.mjs'
import { eventually } from './harness-bridge-host.mjs'
import { OWNERSHIP } from './running-ownership.mjs'
import { PLUGIN_WORKSPACES } from './running-plugin-service.mjs'

export const OWNERS = 'change_owners'
export const MODULES = ['check-plan', 'ownership']
/** The files of the map's own fixture, in the three plugins it covers. */
export const FILES = {
  issues: 'plugins/issues/src/workflows/workflow-launch-reconcile.ts',
  pipelines: 'plugins/pipelines/src/engine/run-store.ts',
  receipts: 'plugins/pipelines/src/contracts/pipelines-exports-v1.ts',
  workstreams: 'plugins/workstreams/src/providers/scope-lease-ops.ts',
  notes: 'plugins/notes/src/notes.ts'
}
/** Enforcement needs reviewed changes in its own area. */
const pilotFiles = (enforced) =>
  (enforced.length > 0 ? enforced : ['issues']).map((id) => `plugins/${id}/src/pilot.ts`)
const DOMAINS = ['issues', 'pipelines', 'workstreams', 'notes'].map((id) => ({
  id,
  label: id[0].toUpperCase() + id.slice(1),
  roots: [`plugins/${id}/`],
  contracts: [`plugins/${id}/src/contracts/`]
}))

export const git = (folder, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Quirky Test',
      '-c',
      'user.email=quirky@example.test',
      '-c',
      'maintenance.auto=false',
      ...args
    ],
    { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim()

function ownedFiles({ fixtureMap, MAP_FILE, mappedFiles, original }) {
  const map = fixtureMap()
  return {
    ...Object.fromEntries(
      [
        ...mappedFiles(map),
        ...Object.values(FILES),
        ...pilotFiles(DOMAINS.map(({ id }) => id))
      ].map((file) => [file, original(file)])
    ),
    [MAP_FILE]: JSON.stringify(map)
  }
}

/** What a person does before owners are asked by themselves: accepts the map, reviews five changes,
 *  names the agents and turns consultation on. */
async function adopt(plugins, { MAP_FILE }, { project, workspaceId, consults, enforced }) {
  await plugins.call(
    'ownership_map_propose',
    { path: MAP_FILE, workspaceId, domains: DOMAINS },
    project
  )
  const { maps } = await plugins.panel(project)
  const { memberKey, digest } = maps.find(({ state }) => state === 'proposed')
  await plugins.act({ action: 'map.accept', memberKey, digest }, project)
  if (!consults) {
    return
  }
  const paths = pilotFiles(enforced)
  const changes = [{ id: 'pilot', behavior: null, paths, contracts: [], newMechanism: null }]
  for (let reviewed = 0; reviewed < 5; reviewed += 1) {
    const planned = { title: 'Pilot', workspaceId, changes, consult: false }
    const { changeId } = await plugins.call('ownership_plan', planned, project)
    await plugins.call('ownership_check', { changeId, consult: false }, project)
    await plugins.act(
      { action: 'change.assess', changeId, verdict: 'clean', minutes: 1, note: '' },
      project
    )
    await plugins.act({ action: 'change.close', changeId }, project)
  }
  for (const { id } of DOMAINS) {
    await plugins.act({ action: 'domain.owner', domain: id, agent: 'claude' }, project)
  }
  await plugins.act({ action: 'consultation.set', automatic: true }, project)
  for (const domain of enforced) {
    await plugins.act({ action: 'domain.enforce', domain, enforced: true }, project)
  }
}

/** `enforced` are the domains that need a decision; the others only advise. */
export async function ownedChat(
  { host, openAnother, plugins },
  {
    modules = MODULES,
    worktree = true,
    consults = true,
    /** Questions need one; without it the case brings its own. */
    hasWorkstream = consults,
    hasMap = true,
    enforced = [],
    moreFiles,
    grants,
    ...options
  } = {}
) {
  const chat = await openAnother({
    files: { ...ownedFiles(host), ...moreFiles },
    repository: worktree,
    worktree,
    reply: playPlan,
    openWith: onDelegatingHost(),
    capabilities: host.pluginHarnessSources(plugins.service),
    ...options
  })
  const { id: workspaceId, grant } = PLUGIN_WORKSPACES[worktree ? 'git-worktree' : 'folder']
  plugins.place(worktree ? 'git-worktree' : 'folder', chat.project)
  if (worktree) {
    git(chat.project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  }
  let workstreamId = null
  if (hasWorkstream) {
    const workstream = {
      name: 'Owned work',
      goal: 'Exercise ownership',
      launchOrchestrator: false,
      liaisonEnabled: false,
      attachedWorkspaces: [
        {
          workspaceId,
          hostId: 'local',
          repoId: 'repo-1',
          label: 'Owned work',
          isFolder: !worktree
        }
      ]
    }
    workstreamId = (await plugins.inWorkstreams('workstreams_create', workstream, grant)).id
  }
  if (hasMap) {
    const pilots = pilotFiles(enforced).map((file) => path.join(chat.project, file))
    const originals = pilots.map((file) => readFileSync(file, 'utf8'))
    pilots.forEach((file) => writeFileSync(file, 'pilot\n'))
    await adopt(plugins, host, { project: grant, workspaceId, consults, enforced })
    pilots.forEach((file, at) => writeFileSync(file, originals[at]))
  }
  if (grants) {
    await plugins.setGrants(OWNERSHIP, grants)
  }
  await chat.decide('extension', { modules, allowUntested: true })
  await chat.start()
  return talkingTo(chat, plugins, { workspaceId, project: grant, workstreamId })
}

const byArea = (items) =>
  Object.fromEntries(
    items.flatMap(({ id, status, reason }) =>
      id.startsWith('ownership:') ? [[id.slice('ownership:'.length), reason ?? status]] : []
    )
  )

function talkingTo(chat, plugins, { workspaceId, project, workstreamId }) {
  let turns = 0
  const checklist = async () => (await currentRow(chat))?.checklist ?? null
  const items = async () => byArea((await checklist())?.items ?? [])
  const results = () => toolResults(chat.requests().at(-1))
  return Object.assign(chat, {
    /** The agent makes these calls, one after another, and stops. */
    async does(...calls) {
      turns += 1
      await chat.post(plan(...calls, says('Done.')))
      await chat.settled(turns, { limitMs: 60_000 })
      return results().slice(-calls.length)
    },
    checklist,
    /** What the strip under the chat says about owners. */
    strip: async () =>
      (await chat.rows()).findLast(({ body }) => body.key === 'status:quirky:ownership')?.body
        .payload?.head,
    items,
    /** What the host itself says of the present files, once it has read them. */
    heldNow: () =>
      eventually('the owners of the latest files to be read', async () => {
        const held = await chat.sessions.changeOwnership.held(chat.sessionId)
        return held.every(({ reason }) => reason !== 'ownership_being_read') && byArea(held)
      }),
    /** Waits until what holds the work, by area, is exactly this. */
    holds: (expected, limitMs) =>
      eventually(
        `the owners' items to be ${JSON.stringify(expected)}`,
        async () => isDeepStrictEqual(await items(), expected),
        limitMs
      ).catch(async (error) => {
        throw new Error(`${error.message}, not ${JSON.stringify(await items())}`, { cause: error })
      }),
    /** Everything the chat shows about owners, which a phone shows too. */
    says: async (text, limitMs) =>
      eventually(
        `"${text}" in the chat`,
        async () => (await chat.statusRows()).some((row) => row.includes(text)),
        limitMs
      ).catch(async (error) => {
        throw new Error(`${error.message}: ${(await chat.statusRows()).join(' | ')}`)
      }),
    asksOnly: (...labels) =>
      eventually(
        `${labels.join(' and ')} to be asked`,
        async () =>
          JSON.stringify(plugins.asked().toSorted()) ===
          JSON.stringify(labels.map((label) => `${label} owner`).toSorted())
      ).catch((error) => {
        throw new Error(`${error.message}, not ${plugins.asked().join(', ')}`)
      }),
    /** The review the plugin keeps of this chat's change. */
    async review() {
      const asked = { workspaceId, paths: [FILES.notes] }
      const { change } = await plugins.call('ownership_targets', asked, project)
      return plugins.call('ownership_status', { changeId: change.changeId }, project)
    },
    /** Answers as the agent that was started for the area. */
    async answer(area, input, as = plugins.ownerOf(area, workspaceId.replace(/^worktree:/, ''))) {
      const { domains } = await this.review()
      const { consultation } = domains.find(({ domain }) => domain === area)
      const answered = { consultationId: consultation.id, ...input }
      return plugins.callAs(as, 'ownership_answer', answered, project)
    },
    /** A person's answer to what the plugin put in front of them. */
    answerAsPerson: (decisionId, answer) =>
      plugins.answerAsPerson(workstreamId, decisionId, answer),
    /** What the app does when it stops and starts: it knows only what it stored. */
    async restartHost() {
      await chat.restartPiBolt()
      chat.sessions.changeOwnership.forget(chat.sessionId)
    },
    inProject: (file) => path.join(chat.project, file)
  })
}

export const change = (...paths) => ({ paths })
export const plans = (title, ...changes) => uses(OWNERS, { action: 'plan', title, changes })
export const status = uses(OWNERS, { action: 'status' })
export const edits = (file, content = 'changed\n') => uses('write', { path: file, content })
export const runs = (command) => uses('bash', { command })
export const append = (file) => runs(`echo more >> ${file}`)
