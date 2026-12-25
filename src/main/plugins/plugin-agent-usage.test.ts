import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentUsageSample } from '../../shared/plugins/agent-usage'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { authorizeSource } from './plugin-source-identity'
import { readScopedAgentUsageSession } from './plugin-agent-usage'
import { PluginWorkflows } from './plugin-workflows'

const tempDirs: string[] = []

function usagePlugin(projectScopes: string[], generation = 'gen-1') {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    id: 'usage-audit',
    publisher: 'lab',
    version: '1.0.0',
    name: 'Usage Audit',
    main: 'worker.mjs',
    engines: { quirky: '>=1.0.0' },
    requires: {
      commands: 1,
      projects: 1,
      invocation: 1,
      agentUsage: 1
    },
    capabilities: [{ kind: 'projects:read' }, { kind: 'agentUsage:read' }],
    contributes: {
      commands: [{ id: 'audit', title: 'Audit', internal: true }]
    }
  })
  const result = authorizeSource(
    {
      pluginKey: 'lab.usage-audit',
      manifest,
      rootDir: '/tmp/usage-audit',
      generation,
      contentHash: 'b'.repeat(64),
      consentFingerprint: 'd'.repeat(64),
      isDev: false
    },
    'installed',
    {
      projectId: projectScopes[0],
      projectGrants: { 'lab.usage-audit': projectScopes }
    }
  )
  if ('error' in result) {
    throw new Error(result.error)
  }
  return result
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('agentUsage@1', () => {
  it('pages samples by resumable cursor, handles late arrivals, and distinguishes unavailable vs zero', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'quirky-usage-'))
    tempDirs.push(profileDir)
    const samples: AgentUsageSample[] = [
      {
        sampleId: 's-1',
        cursor: 's-1',
        sessionId: 'sess-1',
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        agent: 'claude',
        model: 'claude-sonnet',
        revision: 1,
        capturedAt: 1000,
        micros: '0',
        currency: 'USD',
        quality: 'reported'
      },
      {
        sampleId: 's-2',
        cursor: 's-2',
        sessionId: 'sess-1',
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        agent: 'claude',
        model: 'claude-sonnet',
        revision: 2,
        capturedAt: 2000,
        micros: null,
        currency: null,
        quality: 'unavailable'
      }
    ]
    const plugin = usagePlugin(['project:p1'])
    const workflows = new PluginWorkflows(
      profileDir,
      undefined,
      async () => null,
      () => true,
      async () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        async listProjectSamples(projectKey) {
          return samples.filter((s) => s.projectKey === projectKey)
        }
      }
    )
    workflows.reconcile([plugin])
    const call = workflows.bind(plugin)

    const page1 = (await call('agentUsage.changes', {
      projectKey: 'project:p1',
      limit: 1
    })) as { items: AgentUsageSample[]; cursor: string | null }
    expect(page1.items).toHaveLength(1)
    expect(page1.items[0]!.micros).toBe('0')
    expect(page1.cursor).toBe('s-1')

    // Late usage sample arrives after first read.
    samples.push({
      sampleId: 's-3',
      cursor: 's-3',
      sessionId: 'sess-1',
      projectKey: 'project:p1',
      workspaceId: 'worktree:wt-1',
      agent: 'claude',
      model: 'claude-sonnet',
      revision: 3,
      capturedAt: 3000,
      micros: '4200',
      currency: 'USD',
      quality: 'reported'
    })

    const page2 = (await call('agentUsage.changes', {
      projectKey: 'project:p1',
      cursor: page1.cursor!,
      limit: 10
    })) as { items: AgentUsageSample[]; cursor: string | null }
    expect(page2.items.map((item) => item.sampleId)).toEqual(['s-2', 's-3'])
    expect(page2.cursor).toBeNull()

    const session = (await call('agentUsage.session', {
      projectKey: 'project:p1',
      sessionId: 'sess-1'
    })) as { coverage: string; samples: AgentUsageSample[] }
    expect(session.coverage).toBe('partial')
    expect(session.samples).toHaveLength(3)

    await expect(
      call('agentUsage.changes', { projectKey: 'project:p1', cursor: 'missing-cursor' })
    ).rejects.toThrow('cursor_expired')
    await expect(call('agentUsage.changes', { projectKey: 'project:p2' })).rejects.toThrow(
      'scope_denied'
    )

    // Revoking generation blocks further usage reads.
    workflows.reconcile([])
    await expect(call('agentUsage.changes', { projectKey: 'project:p1' })).rejects.toThrow(
      'stale_generation'
    )
    workflows.close()
  })

  it('covers a session whole when each of its costs is known, estimated or not', async () => {
    const sample: AgentUsageSample = {
      sampleId: 's-1',
      cursor: 's-1',
      sessionId: 'sess-1',
      projectKey: 'project:p1',
      workspaceId: null,
      agent: 'claude',
      model: null,
      revision: 1,
      capturedAt: 1000,
      micros: '250000',
      currency: 'USD',
      quality: 'estimated'
    }
    const coverageOf = async (samples: AgentUsageSample[]) => {
      const usage = await readScopedAgentUsageSession(
        usagePlugin(['project:p1']),
        { projectKey: 'project:p1', sessionId: 'sess-1' },
        { listProjectSamples: async () => samples },
        () => {}
      )
      return usage.coverage
    }
    await expect(coverageOf([sample])).resolves.toBe('complete')
    await expect(coverageOf([sample, { ...sample, quality: 'partial' }])).resolves.toBe('partial')
  })
})
