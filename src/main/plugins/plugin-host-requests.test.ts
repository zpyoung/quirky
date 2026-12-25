import { readFileSync } from 'node:fs'
import { expect, it, onTestFinished, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'
import { sendHostRequest, verifyConsumerRequest, type HostRequest } from './plugin-host-requests'
import {
  installHostRequestOwner,
  requestForWorkspace,
  workspaceProviderScope
} from './workspace-provider-request'

const projectKey = 'folder:notes'
const manifest = pluginManifestSchema.parse({
  ...JSON.parse(readFileSync('plugins/ownership/quirky-plugin.json', 'utf8')),
  // The release build writes the real range.
  engines: { quirky: '>=2.0.0' }
})
const ownership: ValidDiscoveredPlugin = {
  pluginKey: 'quirky.ownership',
  rootDir: '/ownership',
  isDev: false,
  contentHash: null,
  projectScopes: [projectKey],
  generation: 'one',
  consentFingerprint: 'ownership',
  manifest
}
const lookup: HostRequest = {
  consumer: 'quirky.heimdall',
  pluginKey: ownership.pluginKey,
  name: 'lookup',
  version: 1,
  projectKey,
  input: { version: 1 }
}

function host() {
  const plugins = new Map([[ownership.pluginKey, ownership]])
  const find = (key: string) => plugins.get(key)
  let isApproved = true
  const approved = () => isApproved
  const proofs: unknown[] = []
  const invokeCommand = vi.fn<PluginWorkerHandle['invokeCommand']>(
    async (_command, _input, invocation) => {
      proofs.push({
        consumer: invocation?.subject,
        authority: invocation?.authority,
        projectKey,
        name: 'lookup',
        version: 1
      })
      return { status: 'answered' }
    }
  )
  return {
    plugins,
    proofs,
    invokeCommand,
    revoke: () => (isApproved = false),
    verify: (proof: unknown) => verifyConsumerRequest(ownership, proof, find, approved),
    send: (change: Partial<HostRequest> = {}) =>
      sendHostRequest({ ...lookup, ...change }, find, approved, async () => ({
        commands: ['lookup'],
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        kill: async () => {},
        onExit: () => {},
        deliverEvent: () => {},
        dispose: async () => {},
        invokeCommand
      }))
  }
}

it('lets Heimdall ask the Ownership plugin, which can check who is asking', async () => {
  const running = host()
  await expect(running.send()).resolves.toEqual({ result: { status: 'answered' } })
  const [proof] = running.proofs

  expect(running.verify(proof)).toBe(true)
  expect(running.verify({ ...lookupProof(proof), projectKey: 'folder:other' })).toBe(false)
  running.revoke()
  expect(running.verify(proof)).toBe(false)
  await expect(running.send()).resolves.toBeNull()
})

it('asks nobody for another project or an operation that does not list Heimdall', async () => {
  const running = host()
  await expect(running.send({ projectKey: 'folder:other' })).resolves.toBeNull()
  await expect(running.send({ version: 2 })).resolves.toBeNull()
  expect(running.invokeCommand).not.toHaveBeenCalled()
})

it('refuses the host identity while a plugin claims the same key', async () => {
  const running = host()
  await running.send()
  running.plugins.set('quirky.heimdall', { ...ownership, pluginKey: 'quirky.heimdall' })

  expect(running.verify(running.proofs[0])).toBe(false)
  await expect(running.send()).resolves.toBeNull()
})

it('rejects an answer from a generation that was replaced while it ran', async () => {
  const running = host()
  running.invokeCommand.mockImplementationOnce(async () => {
    running.plugins.set(ownership.pluginKey, { ...ownership, generation: 'two' })
    return { status: 'answered' }
  })
  await expect(running.send()).rejects.toThrow('stale_generation')
})

it('stops at once when the owner withdraws the project, before the plugin is refreshed', async () => {
  const running = host()
  const grants: Record<string, string[]> = { [ownership.pluginKey]: [projectKey] }
  installHostRequestOwner({
    whenReady: async () => {},
    options: {
      isPluginSystemEnabled: () => true,
      projectGrants: () => grants,
      projectCatalog: async () => ({
        projects: [],
        repos: [],
        groups: [],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        worktrees: []
      })
    },
    workflows: { requestForHost: running.send }
  })
  onTestFinished(() => installHostRequestOwner(null))
  const ask = () =>
    requestForWorkspace('quirky.heimdall', lookup, { worktreeId: projectKey, repoId: '' }, () => ({
      version: 1
    }))
  await expect(ask()).resolves.toEqual({ result: { status: 'answered' } })

  running.invokeCommand.mockImplementationOnce(async () => {
    grants[ownership.pluginKey] = []
    return { status: 'answered' }
  })
  await expect(ask()).rejects.toThrow('stale_generation')
  await expect(ask()).resolves.toBeNull()
  expect(running.invokeCommand).toHaveBeenCalledTimes(2)
})

it('names folder workspaces, grouped repositories and unknown workspaces', () => {
  const catalog = {
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    projects: [{ id: 'product', displayName: 'Product', sourceRepoIds: ['app'] }],
    worktrees: [{ id: 'app::/work/app', repoId: 'app', projectId: 'product' }]
  }
  expect(workspaceProviderScope(catalog, { worktreeId: 'folder:notes', repoId: 'x' })).toEqual({
    projectKey: 'folder:notes',
    memberKey: 'notes'
  })
  expect(workspaceProviderScope(catalog, { worktreeId: 'folder:gone', repoId: 'x' })).toBeNull()
  expect(workspaceProviderScope(catalog, { worktreeId: 'app::/work/app', repoId: 'app' })).toEqual({
    projectKey: 'project:product',
    memberKey: 'app'
  })
})

function lookupProof(proof: unknown): object {
  if (typeof proof !== 'object' || proof === null) {
    throw new Error('The provider was never asked')
  }
  return proof
}
