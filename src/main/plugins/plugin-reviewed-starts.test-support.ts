import { vi } from 'vitest'
import { parsePluginManifest } from '../../shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginLaunchOutcome, PluginSessionRuntime } from './plugin-session-runtime'
import { authorizeSource } from './plugin-source-identity'

export const PLUGIN_KEY = 'quirky.probe'
export const PROJECT = 'project:a'
export const WORKTREE = 'repo-a::/work/a'
export const OTHER_WORKTREE = 'repo-b::/work/b'
/** A folder workspace is its own project. */
export const FOLDER = 'folder:notes'

const DRAFT_CHECK = {
  name: 'loops.verifyDraft',
  version: 1,
  handler: 'loop-draft.verify',
  consumers: ['quirky.host']
}

/** A plugin granted project a and the folder, with the contract and its draft check unless told otherwise. */
export function reviewedStartPlugin({
  contract = true,
  draftCheck = true
} = {}): ValidDiscoveredPlugin {
  const parsed = parsePluginManifest({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'quirky',
    id: 'probe',
    name: 'Probe',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    main: 'worker.mjs',
    requires: {
      commands: 1,
      invocation: 1,
      projects: 1,
      sessions: 1,
      'sessions.directory': 1,
      ...(contract ? { 'sessions.reviewedStart': 1 } : {}),
      ...(draftCheck ? { requests: 1 } : {})
    },
    capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
    contributes: {
      commands: [{ id: 'probe.run', title: 'Probe' }],
      ...(draftCheck ? { provides: [DRAFT_CHECK] } : {})
    }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const authorized = authorizeSource(
    {
      pluginKey: PLUGIN_KEY,
      manifest: parsed.manifest,
      rootDir: '/tmp/probe',
      generation: 'gen-1',
      contentHash: 'b'.repeat(64),
      consentFingerprint: 'd'.repeat(64),
      isDev: false
    },
    'installed',
    { projectId: PROJECT, projectGrants: { [PLUGIN_KEY]: [PROJECT, FOLDER] } }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

export const catalog = async () => ({
  projects: ['a', 'b'].map((id) => ({ id, displayName: id, sourceRepoIds: [`repo-${id}`] })),
  groups: [],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: 'group-notes' }],
  worktrees: [
    { id: WORKTREE, repoId: 'repo-a', projectId: 'a' },
    { id: OTHER_WORKTREE, repoId: 'repo-b', projectId: 'b' }
  ],
  repos: [
    { id: 'repo-a', projectGroupId: null },
    { id: 'repo-b', projectGroupId: null }
  ]
})

export const CHAT_LAUNCH = {
  outcome: { kind: 'structured' as const, sessionId: 'chat-1', handle: 'tab-1' },
  worktreeId: WORKTREE,
  receipt: {
    mode: 'structured' as const,
    preferred: 'structured' as const,
    reason: 'requested' as const,
    detail: '.'
  }
}

/** A host with one chat, whose launch ledger a test fills in by hand. */
export function fakeSessionHost() {
  const outcomes = new Map<string, PluginLaunchOutcome>()
  const call = vi.fn<PluginSessionRuntime['call']>(async (method) => {
    switch (method) {
      case 'agent.launchReplay':
        return { ok: true, result: CHAT_LAUNCH }
      case 'agentSession.createSupport':
        return { ok: true, result: { supported: true } }
      case 'preflight.detectAgents':
        return { ok: true, result: ['claude'] }
      case 'terminal.list':
        return { ok: true, result: { terminals: [] } }
      default:
        return { ok: false, code: 'unexpected', message: method }
    }
  })
  const launchOutcome = vi.fn(
    async (launchId: string): Promise<PluginLaunchOutcome> =>
      outcomes.get(launchId) ?? { status: 'unknown' }
  )
  const host: PluginSessionRuntime = {
    call,
    launchOutcome,
    chats: async () => [
      {
        sessionId: 'chat-1',
        workspaceId: WORKTREE,
        agent: 'claude',
        name: null,
        open: true,
        running: false,
        state: 'idle'
      }
    ],
    unservedReason: async () => null,
    paneHandle: () => null,
    isAsleep: () => false,
    renameChat: async () => {},
    stopChat: async () => {}
  }
  return { host, call, outcomes, launchOutcome }
}
