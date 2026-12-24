import { readFileSync } from 'node:fs'
import { afterEach, vi } from 'vitest'
import { runTool } from '../../../plugins/issues/src/tools'
import { IssueRefSchema } from '../../../plugins/issues/src/issues-params'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { listAvatarActions, runAvatarAction } from '../plugins/plugin-avatar-actions'
import { scopedToolCaller } from '../plugins/plugin-command-invocation'
import { SESSION_ID, createGateHarness, userTurn } from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

export const PROJECT = 'project:github:owner/billing'
export const FOLDER = 'folder:notes'
export const GENERATION = '620c6a19-a207-4a89-80a1-11bd90c38025'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** Exercises gate consent through the real Issues manifest, action catalog and tool validation. */
export function setupIssueAction(
  hostId = AVATAR_LOCAL_HOST_ID,
  projectKey = PROJECT,
  text = 'File an issue in billing: Show a recap after each wave',
  scopeHostIds?: string[]
) {
  const harness = createGateHarness(userTurn(text), {
    hostIds: scopeHostIds === undefined ? undefined : () => scopeHostIds
  })
  cleanups.push(() => harness.stores.database.close())
  const manifest = pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(new URL('../../../plugins/issues/quirky-plugin.json', import.meta.url), 'utf8')
    ),
    engines: { quirky: '>=2.0.0' }
  })
  const plugin = {
    pluginKey: 'quirky.issues',
    rootDir: '/issues',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: GENERATION,
    projectScopes: [PROJECT, FOLDER]
  }
  const issues = new Map<string, Set<string>>()
  const show = vi.fn(async (input: unknown): Promise<unknown> => {
    const ref = IssueRefSchema.parse(input)
    if (issues.get(ref.target?.project ?? '')?.has(ref.id)) {
      return { ok: true, value: { issue: { id: ref.id } } }
    }
    return { ok: false, code: 'not_found', message: 'No issue matches this ID' }
  })
  const saved: { id: string; input: unknown }[] = []
  const save = vi.fn(async (id: string, input: unknown): Promise<unknown> => {
    saved.push({ id, input })
    return { ok: true, value: { kind: 'created', issue: { id: `TEST-${saved.length}`, input } } }
  })
  const host: Parameters<typeof runAvatarAction>[0] = {
    options: { projectId: undefined },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    activationState: () => 'approved',
    invokeCommand: async (_key, command, params, caller) =>
      runTool(scopedToolCaller(plugin, command, params, caller), params, (id, input) =>
        id === 'show' ? show(input) : save(id, input)
      )
  }
  harness.rpc.on(hostId, 'project.list', () => ({
    projects: [
      {
        id: 'github:owner/billing',
        displayName: 'workday-billing',
        sourceRepoIds: ['repo-billing']
      }
    ]
  }))
  harness.rpc.on(hostId, 'folderWorkspace.list', () => ({
    folderWorkspaces: [{ id: 'notes', name: 'Notes' }]
  }))
  harness.rpc.on(hostId, 'plugins.listActions', () => listAvatarActions(host, SESSION_ID))
  harness.rpc.on(hostId, 'plugins.runAction', (params) =>
    runAvatarAction(host, SESSION_ID, PluginRunActionParams.parse(params))
  )
  const call = {
    verb: 'plugins.runAction',
    host: hostId,
    args: {
      pluginKey: 'quirky.issues',
      generation: GENERATION,
      projectKey,
      version: 1,
      name: 'create',
      input: {
        kind: 'task',
        title: 'Show a recap after each wave',
        description: 'Say what got through and which tower did the most damage.'
      }
    }
  }
  return { harness, host, plugin, call, save, saved, issues, show }
}

/** Returns plugin executions, including declared reads, apart from catalog discovery. */
export function issueActionCalls(harness: ReturnType<typeof createGateHarness>) {
  return harness.rpc.calls.filter(({ method }) => method === 'plugins.runAction')
}
