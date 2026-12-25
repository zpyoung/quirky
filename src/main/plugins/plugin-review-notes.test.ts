import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { applyDiffCommentChanges } from '../../shared/diff-comment-changes'
import type { DiffComment } from '../../shared/diff-comment-types'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { REVIEW_NOTE_LIMITS } from '../../shared/plugins/review-notes'
import { reviewNotesOwner, type ReviewNoteStore } from './plugin-review-notes-owner'
import { authorizeSource } from './plugin-source-identity'
import { PluginWorkflows } from './plugin-workflows'

const PROJECT = 'project:service'
const FOLDER = 'folder:notes'
const MAIN = 'worktree:repo::/src/main'
const KEY = 'check-0123456789'
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function suggestingPlugin(id: string) {
  const pluginKey = `lab.${id}`
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id,
        name: 'Explorer',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, reviewNotes: 1 },
        capabilities: [{ kind: 'projects:read' }, { kind: 'reviewNotes:add' }],
        contributes: { commands: [{ id: 'suggest', title: 'Suggest', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { [pluginKey]: [PROJECT, FOLDER] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

/** The notes of one worktree and one folder, changed the way the app changes them. */
async function noteHost() {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-review-notes-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const notes = new Map<string, DiffComment[]>([
    [MAIN, []],
    [FOLDER, []]
  ])
  const change = (owner: string, changes: Parameters<typeof applyDiffCommentChanges>[1]) => {
    notes.set(owner, applyDiffCommentChanges(notes.get(owner), changes))
  }
  const selected = (selector: string) => {
    const owner = `worktree:${selector.replace(/^id:/, '')}`
    if (!notes.has(owner)) {
      throw new Error(`selector_not_found ${owner}`)
    }
    return owner
  }
  const store = {
    folders: () => (notes.has(FOLDER) ? [{ id: 'notes', diffComments: notes.get(FOLDER) }] : []),
    updateFolder: async (id, { diffCommentChanges }) => {
      if (!notes.has(`folder:${id}`)) {
        return null
      }
      change(`folder:${id}`, diffCommentChanges)
      return {}
    },
    worktree: async (selector) => ({ diffComments: notes.get(selected(selector)) }),
    updateWorktree: async (selector, { diffCommentChanges }) => {
      change(selected(selector), diffCommentChanges)
    }
  } satisfies ReviewNoteStore
  const catalog = {
    projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['repo'] }],
    repos: [{ id: 'repo', projectGroupId: null }],
    worktrees: [{ id: 'repo::/src/main', repoId: 'repo', projectId: 'service' }],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    groups: []
  }
  const grants: Record<string, string[]> = {
    'lab.explorer': [PROJECT, FOLDER],
    'lab.rival': [PROJECT, FOLDER]
  }
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => catalog,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { projectGrants: () => grants, reviewNotes: reviewNotesOwner(store) }
  )
  cleanups.push(() => workflows.close())
  const plugins = { explorer: suggestingPlugin('explorer'), rival: suggestingPlugin('rival') }
  workflows.reconcile(Object.values(plugins))
  const as = (plugin: ReturnType<typeof suggestingPlugin>) => {
    const call = workflows.bind(plugin)
    return {
      add: (more: Record<string, unknown> = {}) =>
        call('reviewNotes.add', {
          projectKey: PROJECT,
          workspaceId: MAIN,
          key: KEY,
          path: 'src/launch.ts',
          lines: { start: 12, end: 14 },
          body: 'Assert one launch.',
          ...more
        }),
      status: (more: Record<string, unknown> = {}) =>
        call('reviewNotes.status', {
          projectKey: PROJECT,
          workspaceId: MAIN,
          keys: [KEY],
          ...more
        })
    }
  }
  return { notes, grants, catalog, explorer: as(plugins.explorer), rival: as(plugins.rival) }
}

let host: Awaited<ReturnType<typeof noteHost>>
beforeEach(async () => {
  host = await noteHost()
})

it('adds a note once, says who suggests it and keeps what the user changed', async () => {
  const answers = await Promise.all([host.explorer.add(), host.explorer.add()])
  expect(answers).toEqual([{ status: 'added' }, { status: 'already_added' }])
  const [note] = host.notes.get(MAIN)!
  expect(host.notes.get(MAIN)).toHaveLength(1)
  expect(note).toMatchObject({
    worktreeId: 'repo::/src/main',
    filePath: 'src/launch.ts',
    startLine: 12,
    lineNumber: 14,
    body: 'Suggested by Explorer.\n\nAssert one launch.',
    side: 'modified'
  })
  expect(note!.sentAt).toBeUndefined()

  host.notes.set(MAIN, [{ ...note!, body: 'My words.', sentAt: 5 }])
  expect(await host.explorer.add({ body: 'Assert it again.' })).toEqual({ status: 'already_added' })
  expect(host.notes.get(MAIN)![0]!.body).toBe('My words.')
  expect(await host.explorer.status()).toEqual({ notes: [{ key: KEY, state: 'sent' }] })
  host.notes.set(MAIN, [])
  expect(await host.explorer.status()).toEqual({ notes: [] })
})

it('keeps a note on a folder workspace', async () => {
  const folder = { projectKey: FOLDER, workspaceId: FOLDER }
  expect(await host.explorer.add(folder)).toEqual({ status: 'added' })
  expect(host.notes.get(FOLDER)).toMatchObject([{ worktreeId: FOLDER }])
  expect(host.notes.get(MAIN)).toEqual([])
  expect(await host.explorer.status(folder)).toEqual({ notes: [{ key: KEY, state: 'open' }] })
})

it('tells one plugin nothing about the notes of another', async () => {
  await host.explorer.add()
  expect(await host.rival.status()).toEqual({ notes: [] })
  expect(await host.rival.add()).toEqual({ status: 'added' })
  expect(new Set(host.notes.get(MAIN)!.map(({ id }) => id)).size).toBe(2)
})

it('refuses a workspace outside the grant in the same words as one that is not there', async () => {
  const refused = [
    () => host.explorer.add({ workspaceId: 'worktree:elsewhere' }),
    () => host.explorer.add({ workspaceId: FOLDER }),
    () => host.explorer.status({ workspaceId: 'worktree:elsewhere' }),
    () => host.explorer.add({ projectKey: 'project:other' })
  ]
  for (const ask of refused) {
    await expect(ask()).rejects.toThrow(/^scope_denied$/)
  }
  host.grants['lab.explorer'] = [FOLDER]
  await expect(host.explorer.add()).rejects.toThrow('scope_denied')
  await expect(host.explorer.status()).rejects.toThrow('scope_denied')
  expect(host.notes.get(MAIN)).toEqual([])
})

it('answers for a workspace that was just removed, and stops at the limit', async () => {
  host.notes.delete(MAIN)
  expect(await host.explorer.add()).toEqual({ status: 'unavailable' })
  const folder = { projectKey: FOLDER, workspaceId: FOLDER }
  for (let at = 0; at < REVIEW_NOTE_LIMITS.notes; at += 1) {
    expect(await host.explorer.add({ ...folder, key: `check-${at}-of-many` })).toEqual({
      status: 'added'
    })
  }
  expect(await host.explorer.add(folder)).toEqual({ status: 'too_many_notes' })
})

it('refuses a path that leaves the workspace', async () => {
  await expect(host.explorer.add({ path: '../secret.ts' })).rejects.toThrow()
  await expect(host.explorer.add({ path: '/etc/hosts' })).rejects.toThrow()
  expect(host.notes.get(MAIN)).toEqual([])
})
