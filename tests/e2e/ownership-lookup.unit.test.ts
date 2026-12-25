import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ownershipLookupResult,
  type OwnershipLookupQuery
} from '../../plugins/ownership/src/contracts/ownership-lookup-v1'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import {
  FOLDER,
  ownershipHost,
  PROJECT,
  REPO,
  type OwnershipHost,
  type Tree
} from './helpers/ownership-plugin-host'

const LEASE = 'plugins/workstreams/src/providers/scope-lease-ops.ts'
const RETRY_LOOP = 'plugins/issues/src/workflows/launch-retry.ts'

let host: OwnershipHost
let tree: Tree
afterEach(() => host.close())

async function adopted() {
  host = await ownershipHost()
  tree = await host.worktree('lookup')
  await host.adoptMap(tree)
  await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
}

/** A consumer such as Project Resources, which has no access beyond the published route. */
function consumer(projectScopes = [PROJECT, FOLDER, 'project:other']): ValidDiscoveredPlugin {
  return {
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'lab',
      id: 'ownership-consumer',
      name: 'Consumer',
      version: '1.0.0',
      main: 'worker.mjs',
      engines: { quirky: '>=2.0.0' },
      requires: { commands: 1, projects: 1, invocation: 1, requests: 1 },
      capabilities: [{ kind: 'projects:read' }, { kind: 'requests:send' }],
      contributes: { requests: [{ pluginKey: 'quirky.ownership', name: 'lookup', version: 1 }] }
    }),
    pluginKey: 'lab.ownership-consumer',
    projectScopes,
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: 'consumer',
    generation: 'current'
  }
}
const change = (id: string, patch: Partial<OwnershipLookupQuery['changes'][number]> = {}) => ({
  id,
  behavior: null,
  paths: [],
  contracts: [],
  newMechanism: null,
  ...patch
})
const ask = async (
  changes: OwnershipLookupQuery['changes'],
  {
    memberKey = REPO,
    projectKey = PROJECT,
    commit = null
  }: { memberKey?: string; projectKey?: string; commit?: string | null } = {}
) => {
  const plugin = consumer()
  host.plugins.set(plugin.pluginKey, plugin)
  const response = await host.send(plugin.pluginKey, {
    pluginKey: 'quirky.ownership',
    name: 'lookup',
    version: 1,
    projectKey,
    input: { version: 1, memberKey, commit, changes }
  })
  return response.available ? ownershipLookupResult.parse(response.result) : response
}

it('gives the same owner for one file under two collection labels, before and after a link goes', async () => {
  await adopted()
  const collections = new Map([
    ['Launch safety', [LEASE]],
    ['Things to refactor', [LEASE]]
  ])
  const resolve = async () =>
    Promise.all(
      [...collections.values()].map(async ([path = '']) =>
        ask([change('resource', { paths: [path] })])
      )
    )
  const [safety, refactor] = await resolve()
  expect(safety).toEqual(refactor)
  expect(
    await host.value('ownership_lookup', {
      workspaceId: `worktree:${tree.id}`,
      changes: [change('resource', { paths: [LEASE] })]
    })
  ).toEqual(safety)
  expect(safety).toMatchObject({
    status: 'answered',
    basis: { map: { id: 'quirky-core-plugins', revision: 1 } },
    changes: [{ owners: [{ domain: 'workstreams', label: 'Workstreams' }] }],
    mechanisms: [{ id: 'workstreams.workspace-lease' }],
    references: [{ kind: 'review-rule', id: 'rule:workspace-lease' }]
  })

  const workstreamId = await host.workstream(tree)
  const held = () => host.holderOf(`worktree:${tree.id}`)
  expect(held()).toBe(workstreamId)
  collections.delete('Things to refactor')
  await host.restart()
  expect(await resolve()).toEqual([safety])
  expect(held()).toBe(workstreamId)
})

it('tells a caller nothing about a member, project or grant it has no access to', async () => {
  await adopted()
  const secret = [change('resource', { paths: [LEASE] })]
  expect(await ask(secret, { memberKey: 'another-repo' })).toEqual({ version: 1, status: 'denied' })
  expect(await ask(secret, { memberKey: 'notes', projectKey: FOLDER })).toEqual({
    version: 1,
    status: 'denied'
  })
  await expect(ask(secret, { projectKey: 'project:other' })).rejects.toThrow('scope_denied')

  const plugin = host.plugins.get('quirky.ownership')
  if (!plugin) {
    throw new Error('Expected Ownership')
  }
  host.plugins.set('quirky.ownership', { ...plugin, projectScopes: [FOLDER] })
  await expect(ask(secret)).rejects.toThrow('scope_denied')
  await host.tick()
  host.plugins.set('quirky.ownership', plugin)
  // What was read under the lost grant is gone; the accepted map is not.
  expect(await ask(secret)).toEqual({
    version: 1,
    status: 'unavailable',
    reason: 'baseline_unread'
  })
  await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
  expect(await ask(secret)).toMatchObject({ status: 'answered' })

  host.plugins.delete('quirky.ownership')
  expect(await ask(secret)).toEqual({ available: false, reason: 'not_enabled' })
})

it('says when it does not know: ambiguous names, a renamed writer and behavior with no owner', async () => {
  await adopted()
  const changes = [
    change('shared-name', { behavior: 'launch', paths: [RETRY_LOOP] }),
    change('lease', { behavior: 'workspace-lease', paths: [LEASE] }),
    change('export', {
      behavior: 'run-archive-export',
      paths: ['plugins/pipelines/src/history/run-archive-export.ts'],
      newMechanism: { rationale: 'Nothing exports archived runs today.' }
    })
  ]
  const statuses = (answer: Awaited<ReturnType<typeof ask>>) =>
    'status' in answer && answer.status === 'answered'
      ? answer.changes.map(({ status }) => status)
      : answer
  const before = await ask(changes)
  expect(statuses(before)).toEqual(['ambiguous', 'mapped', 'new'])

  const renamed = 'plugins/workstreams/src/providers/workspace-lease.ts'
  await host.advanceMain({ [LEASE]: null, [renamed]: `// ${LEASE}\n` })
  await host.git(tree.path, 'reset', '-q', '--hard', 'origin/main')
  const review = await host.review('ownership_plan', {
    workspaceId: `worktree:${tree.id}`,
    title: 'Change the lease',
    changes: [change('lease', { behavior: 'workspace-lease', paths: [renamed] })]
  })
  expect(review.domains[0]?.items[0]).toMatchObject({
    class: 'unverified',
    mechanism: 'workstreams.workspace-lease',
    reasons: ['mapping_stale']
  })
  const after = await ask(changes)
  expect(statuses(after)).toEqual(['ambiguous', 'stale', 'new'])
  expect('mechanisms' in after && after.mechanisms.map(({ id }) => id)).toEqual(
    'mechanisms' in before && before.mechanisms.map(({ id }) => id)
  )
})

it('links a second implementation to its owner, and records who allowed one and why', async () => {
  await adopted()
  await host.finishPilot(tree)
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  const source = host.agent('lead', `worktree:${tree.id}`)
  host.put(tree.path, RETRY_LOOP, 'while (!reply) launch(newOperationId())\n')
  await host.value(
    'ownership_plan',
    {
      title: 'Retry a lost launch',
      changes: [change('retry', { behavior: 'lost-launch-recovery', paths: [RETRY_LOOP] })]
    },
    source
  )
  const review = await host.review('ownership_check', {}, source)
  const competing = review.domains.find(({ domain }) => domain === 'pipelines')
  expect(competing).toMatchObject({
    items: [{ class: 'competing', mechanism: 'pipelines.launch-receipt', paths: [RETRY_LOOP] }],
    coverage: { covered: false }
  })
  expect(competing?.constraints).toContain(
    'After a lost answer, ask for the receipt under the same operation ID. Never launch again under a new one.'
  )

  expect(await host.gate(review.changeId)).toBe('ownership_held')
  for (const { domain, basis } of review.domains) {
    const exception = { action: 'exception.add', changeId: review.changeId, domain, basis }
    expect(await host.act({ ...exception, reason: '  ' })).toMatchObject({ code: 'invalid_input' })
    await host.act({ ...exception, reason: 'Trial for one release.' })
  }
  expect(await host.gate(review.changeId)).toBe('passed')
  expect(
    z.object({ changes: z.array(z.object({ exceptions: z.unknown() })) }).parse(await host.panel())
      .changes[0]?.exceptions
  ).toContainEqual({
    domain: 'pipelines',
    actor: 'owner',
    reason: 'Trial for one release.',
    paths: 1,
    at: expect.any(Number)
  })

  host.put(tree.path, RETRY_LOOP, 'while (true) launch(newOperationId())\n')
  expect(await host.gate(review.changeId)).toBe('ownership_held')
})

it('covers a folder by its plan, and holds it for a person because the rest cannot be checked', async () => {
  host = await ownershipHost()
  host.putNote('map.json', JSON.stringify(host.folderMap()))
  await host.value(
    'ownership_map_propose',
    { path: 'map.json', workspaceId: FOLDER },
    undefined,
    FOLDER
  )
  await host.acceptProposal(FOLDER)
  const path = 'plugins/issues/src/ui/panel.ts'
  await host.value(
    'ownership_plan',
    { title: 'Edit a note', workspaceId: FOLDER, changes: [change('note', { paths: [path] })] },
    undefined,
    FOLDER
  )
  const review = await host.review('ownership_check', { workspaceId: FOLDER }, undefined, FOLDER)
  expect(review.domains[0]).toMatchObject({
    domain: 'issues',
    items: [
      { class: 'internal', paths: [path] },
      { class: 'unverified', reasons: ['unlisted_changes:folder_has_no_history'] }
    ],
    coverage: { covered: false }
  })
})

it('reads a folder opened as a project the same way, and no folder that is on another host', async () => {
  await adopted()
  host.folders.add(tree.id)
  const path = 'plugins/issues/src/ui/panel.ts'
  const workspaceId = `worktree:${tree.id}`
  await host.value('ownership_plan', {
    title: 'Edit a panel',
    workspaceId,
    changes: [change('panel', { paths: [path] })]
  })
  const review = await host.review('ownership_check', { workspaceId })
  expect(review).toMatchObject({
    unverified: null,
    domains: [
      {
        domain: 'issues',
        items: [
          { class: 'internal', paths: [path] },
          { class: 'unverified', reasons: ['unlisted_changes:folder_has_no_history'] }
        ]
      }
    ]
  })

  host.remote.add(tree.id)
  expect(await host.review('ownership_check', { workspaceId })).toMatchObject({
    unverified: 'peer_unsupported'
  })
  await host.act({ action: 'change.close', changeId: review.changeId })
  host.putNote('map.json', JSON.stringify(host.folderMap()))
  await host.value(
    'ownership_map_propose',
    { path: 'map.json', workspaceId: FOLDER },
    undefined,
    FOLDER
  )
  await host.acceptProposal(FOLDER)
  host.remote.add('notes')
  expect(
    await host.review('ownership_check', { workspaceId: FOLDER }, undefined, FOLDER)
  ).toMatchObject({ unverified: 'peer_unsupported' })
})

it('holds an enforced change it cannot read, and reads nothing outside the project', async () => {
  await adopted()
  await host.finishPilot(tree)
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  const { changeId } = await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
  expect(await host.gate(changeId)).toBe('passed')
  await host.git(tree.path, 'update-ref', '-d', 'refs/remotes/origin/main')
  expect(await host.gate(changeId)).toBe('ownership_held')

  expect(
    await host.call('ownership_check', { workspaceId: 'worktree:someone-elses' })
  ).toMatchObject({ code: 'scope_denied' })
  await expect(
    host.panelCommand('panel.read', { projectKey: 'project:other' }, 'paired-device')
  ).rejects.toThrow('scope_denied')
})

it('refuses paths and IDs it cannot look up, and changes its basis when a rule goes', async () => {
  await adopted()
  const panel = 'plugins/issues/src/ui/panel.ts'
  const planned = (id: string, path: string) =>
    host.call('ownership_plan', {
      title: 'Plan',
      workspaceId: `worktree:${tree.id}`,
      changes: [change(id, { paths: [path] })]
    })
  expect(await planned('panel', './src/panel.ts')).toMatchObject({ code: 'invalid_input' })
  expect(await planned('unplanned', panel)).toMatchObject({ code: 'invalid_input' })
  expect(await ask([change('panel', { paths: ['plugins/issues/'] })])).toEqual({
    version: 1,
    status: 'unavailable',
    reason: 'malformed_query'
  })

  const { id: ruleId } = z.looseObject({ id: z.string() }).parse(
    await host.value('ownership_rule_propose', {
      domain: 'issues',
      text: 'Panel wording needs no review.',
      paths: [panel]
    })
  )
  const basis = async () => {
    const answer = await ask([change('panel', { paths: [panel] })])
    return 'basis' in answer ? answer.basis : answer
  }
  await host.act({ action: 'rule.accept', ruleId })
  const withRule = await basis()
  expect(await basis()).toEqual(withRule)
  await host.act({ action: 'rule.retire', ruleId })
  expect(await basis()).not.toEqual(withRule)
})

it('gives a mapped file to the domain that holds its path when its own domain is not set up', async () => {
  host = await ownershipHost()
  tree = await host.worktree('core')
  await host.adoptMap(tree, {
    domains: [{ id: 'core', label: 'Core', roots: ['plugins/'], contracts: [] }]
  })
  host.put(tree.path, LEASE, 'changed\n')
  const review = await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
  expect(review.domains).toMatchObject([{ domain: 'core', items: [{ paths: [LEASE] }] }])
})

it('refuses a rule for a file that only starts like one the domain names', async () => {
  host = await ownershipHost()
  tree = await host.worktree('exact')
  const owned = 'plugins/issues/src/ui/panel.ts'
  await host.adoptMap(tree, {
    domains: [{ id: 'panel', label: 'Panel', roots: [owned], contracts: [] }]
  })
  const rule = (path: string) =>
    host.call('ownership_rule_propose', {
      domain: 'panel',
      text: 'Wording needs no review.',
      paths: [path]
    })
  expect(await rule(`${owned}x`)).toMatchObject({ code: 'outside_domain' })
  expect(await rule(owned)).toMatchObject({ ok: true })
})
