import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import plugin from '../worker'

const manifest = JSON.parse(
  readFileSync(new URL('../../quirky-plugin.json', import.meta.url), 'utf8')
)
let directory: string | undefined

afterEach(() => {
  plugin.dispose?.()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
})

it('retains an avatar-started issue reference and repairs older unlinked work without guessing from titles', async () => {
  directory = mkdtempSync(join(tmpdir(), 'workstream-tracker-'))
  const path = directory
  const projectKey = 'project:digest'
  const tracker = {
    namespace: 'quirky.issues',
    projectKey,
    uid: 'issue-uid',
    id: 'WRK2-14',
    revision: 3
  }
  // SAFETY: this fixture supplies the ports needed by tools and panel reads; no workspace is launched.
  const context = {
    invocation: { kind: 'avatar', subject: 'avatar', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path, generation: 'test' }) },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'digest', displayName: 'Digest', sourceRepoIds: [] }],
        folders: [],
        worktrees: [],
        repos: [],
        groups: [],
        detached: []
      })
    }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command: { id: string }) => command.id),
    ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler)
  ])
  const call = (name: string, input: Record<string, unknown>) =>
    invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
  const identity = z.object({ value: z.object({ id: z.string(), revision: z.number() }) })
  const created = await call('workstreams_create', {
    name: 'WRK2-14: Give a repository my own name',
    operationId: 'linked',
    tracker,
    launchOrchestrator: false
  })
  const { id } = identity.parse(created).value
  expect(created).toMatchObject({ ok: true, value: { tracker } })
  expect(await call('workstreams_show', { id })).toMatchObject({ value: { tracker } })
  expect(
    await invoke('panel.read', context, { projectKey, view: 'detail', workstreamId: id })
  ).toMatchObject({ workstream: { tracker } })

  const old = identity.parse(
    await call('workstreams_create', {
      name: 'WRK2-14: Older work',
      operationId: 'old',
      launchOrchestrator: false
    })
  ).value
  expect(await call('workstreams_show', { id: old.id })).toMatchObject({ value: { tracker: null } })
  await expect(
    call('workstreams_tracker_set', {
      id: old.id,
      expectedRevision: old.revision,
      tracker: { ...tracker, projectKey: 'project:ungranted' }
    })
  ).rejects.toThrow('scope_denied')
  expect(
    await call('workstreams_tracker_set', {
      id: old.id,
      expectedRevision: old.revision,
      tracker
    })
  ).toMatchObject({ ok: true, value: { workstream: { tracker } } })
  expect(
    await call('workstreams_tracker_set', {
      id: old.id,
      expectedRevision: old.revision,
      tracker: { ...tracker, uid: 'different-issue' }
    })
  ).toMatchObject({ ok: false, code: 'stale_revision' })
  expect(await call('workstreams_list', {})).toMatchObject({
    value: expect.arrayContaining([
      expect.objectContaining({ id: old.id, tracker }),
      expect.objectContaining({ id, tracker })
    ])
  })
  expect(
    await invoke('panel.read', context, { projectKey, view: 'detail', workstreamId: old.id })
  ).toMatchObject({ workstream: { tracker } })
})
