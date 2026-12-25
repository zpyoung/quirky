// A host without a window whose saved resources a paired client reads.
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FrozenSource } from '../../../plugins/project-resources/src/frozen-input'
import { launchHeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { folder, hostGrants, project, resources, seedProfile } from './project-resources-profile'
import { inStore, newStepId, seedPreset, storeDirectory } from './project-resources-store'
import { expect } from './quirky-app'

export const savedPlan = 'Read before changing CI'
export const savedLink = {
  id: 'res_00000000-0000-4000-8000-00000000000d',
  label: 'Runner guide',
  url: 'https://example.com/runner-guide'
}

const insertLink = (() => {
  const { id, label, url } = savedLink
  const identity = JSON.stringify(['url', url])
  const source = { kind: 'link', identity, name: 'example.com/runner-guide', url }
  const texts = [identity, JSON.stringify(source), JSON.stringify({ label })]
  const [identityText, sourceText, userText] = texts.map((text) => `'${text}'`)
  return `INSERT INTO resources VALUES ('local', 'project:app', '${id}', 3, ${identityText}, ${sourceText}, ${userText}, '{"savedFrom":"desktop"}', 1, 1790000001800, 1790000001800, NULL, NULL);`
})()

/** Its goal is only for the person who started it, so no paired device may read it. */
export const startedTask = {
  id: 'stt_00000000-0000-4000-8000-000000000001',
  digest: 'a'.repeat(64),
  goal: 'Ask why the July invoice doubled',
  place: 'Release desk'
}

/** Leaves what this version saves for a started task, once the plugin has upgraded the store. */
export function seedStartedTask(userDataDir: string) {
  const { id, digest, goal, place } = startedTask
  const at = 1790000002000
  inStore(userDataDir, (db) => {
    for (const key of [project, folder]) {
      db.prepare(
        `INSERT INTO starts (host_id, project_key, id, target, summary, place_name, subject, digest,
           expires_at, status, sent_at, reference, worker, prompt, created_at, updated_at)
         VALUES ('local', ?, ?, 'task', ?, ?, 'desktop', ?, ?, 'applied', ?, 'session-1', 'started',
           'sent', ?, ?)`
      ).run(key, id, goal, place, digest, at, at, at, at)
      db.prepare(
        `INSERT INTO start_resources
           (host_id, project_key, start_id, resource_id, revision, binding_revision, listed)
         VALUES ('local', ?, ?, ?, 3, 1, 1)`
      ).run(key, id, savedLink.id)
    }
  })
}

/** Only its label, state and dates may reach a paired device. */
export const exactCopy = {
  id: 'inp_00000000-0000-4000-8000-000000000001',
  label: 'The plan in July',
  text: 'Never promise a refund by phone',
  loop: 'Quiet refund loop',
  workspace: 'folder:/private/refund-desk',
  digest: 'b'.repeat(64),
  contentDigest: 'c'.repeat(64),
  manifestDigest: 'd'.repeat(64)
}

/** Leaves an exact copy that a loop opened, once the plugin has upgraded the store. */
export function seedExactCopy(userDataDir: string, resourceId: string) {
  const { id, label, text, loop, workspace, digest, contentDigest, manifestDigest } = exactCopy
  const source: FrozenSource = {
    version: 1,
    kind: 'project-path',
    identity: 'project-path:refund-plan.md',
    name: 'refund-plan.md',
    hostId: 'local',
    workspace,
    headCommit: 'e'.repeat(40),
    uncommitted: false,
    manifestDigest,
    lines: null,
    record: null,
    coverage: { files: 1, bytes: text.length, omitted: {} },
    keptText: null
  }
  const at = Date.now()
  inStore(userDataDir, (db) => {
    for (const key of [project, folder]) {
      db.prepare(
        `INSERT INTO frozen_inputs
           (host_id, project_key, id, resource_id, binding_revision, label, source_json, revision,
            digest, salt, content_digest, body, characters, state, withdrawals, captured_at,
            expires_at)
         VALUES ('local', ?, ?, ?, 1, ?, ?, 'git:refund', ?, 'salt', ?, ?, ?, 'kept', 0, ?, ?)`
      ).run(
        key,
        id,
        resourceId,
        label,
        JSON.stringify(source),
        digest,
        contentDigest,
        text,
        text.length,
        at,
        at + 7 * 24 * 3600 * 1000
      )
      db.prepare(
        `INSERT INTO frozen_input_uses
           (host_id, project_key, input_id, consumer, kind, place_id, name, first_at, last_at)
         VALUES ('local', ?, ?, 'quirky.loops', 'loop', 'loop-1', ?, ?, ?)`
      ).run(key, id, loop, at, at)
    }
  })
}

export const savedPreset = {
  id: 'pst_00000000-0000-4000-8000-000000000001',
  name: 'Release day',
  steps: [
    {
      kind: 'resource',
      id: newStepId(),
      required: false,
      resourceId: savedLink.id,
      bindingRevision: 1
    },
    {
      kind: 'terminal',
      id: newStepId(),
      required: false,
      profile: 'default',
      title: 'Release shell'
    }
  ]
}

/** Leaves a preset in both, in a store that the plugin has upgraded. */
export function seedSavedPreset(userDataDir: string) {
  for (const projectKey of [project, folder]) {
    seedPreset(userDataDir, { projectKey, ...savedPreset })
  }
}

/** Leaves what an older version saved, in both the project and the folder. */
async function seedOlderStore(userDataDir: string) {
  const directory = storeDirectory(userDataDir)
  await mkdir(directory, { recursive: true })
  const older = await readFile(
    resolve('plugins/project-resources/src/fixtures/store-v3.sql'),
    'utf8'
  )
  const saved = `${older}\n${insertLink}\n`
  const db = new DatabaseSync(join(directory, 'project-resources.db'))
  try {
    db.exec(saved.replaceAll("'project:app'", `'${folder}'`))
    db.exec(
      saved
        .split('\n')
        .filter((line) => line.startsWith('INSERT INTO'))
        .join('\n')
        .replaceAll("'project:app'", `'${project}'`)
    )
  } finally {
    db.close()
  }
}

/** A paired device reads nothing until it is granted a project. */
export async function launchResourcesHost(
  pairingScope: 'runtime' | 'mobile',
  base: string,
  repository: string
) {
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope,
    pinnedServePort: true,
    extraEnv: hostGrants,
    prepareProfile: async (directory) => {
      await seedProfile(directory, base, repository)
      await seedOlderStore(directory)
    }
  })
  try {
    const { result } =
      await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
        'plugins.list'
      )
    const reviewedFingerprint = result.find((p) => p.pluginKey === resources)?.consentFingerprint
    expect(reviewedFingerprint).toBeTruthy()
    await host.client.call('plugins.consent', {
      pluginKey: resources,
      reviewedFingerprint,
      decision: 'approve'
    })
    return host
  } catch (error) {
    await host.dispose()
    throw error
  }
}
