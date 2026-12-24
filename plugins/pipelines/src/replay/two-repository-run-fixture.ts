import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import { pipelineDefinitionSchema } from '../domain/pipeline-schema'
import { PipelineEngine } from '../engine/pipeline-engine'
import { PipelineRunStore } from '../engine/run-store'
import { createFakeScopePort } from '../engine/scope-port'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'
import { readWaitingDiffs } from './diff-capture'
import { saveReplaySettings } from './replay-settings'

export const FIXTURE_PROJECT = 'project:shop'
export const SEEDED_SECRET = `ghp_${'s'.repeat(36)}`
/** Text only a reviewer and a hand-over wrote. No worker may ever be given it. */
export const AUDIT_ONLY_MARKER = 'audit-only-marker-7f3a'

const scopeId = 'ws_shop'
const MEMBERS = ['service', 'web'] as const
type Member = (typeof MEMBERS)[number]

const definition = pipelineDefinitionSchema.parse({
  id: 'ship',
  name: 'Ship',
  stages: [
    {
      id: 'build',
      name: 'Build',
      prompt: 'Build the change.',
      gate: { kind: 'evidence', check: 'shell', command: 'test -f built.txt' }
    },
    {
      id: 'review',
      name: 'Review',
      prompt: 'Review the change.',
      skill: null,
      gate: { kind: 'reviewer' }
    }
  ]
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim()
}

/** Two real repositories under a real engine, so diffs and commits are never made up. */
export class TwoRepositoryRun {
  readonly directory = mkdtempSync(join(tmpdir(), 'pipelines-replay-'))
  readonly workstreams = new FakeWorkstreamsProvider()
  db: PipelinesDb
  runs: PipelineRunStore
  engine: PipelineEngine
  runId = ''
  hostCalls = 0
  private launches = 0

  constructor(keepContent: boolean) {
    for (const member of MEMBERS) {
      mkdirSync(this.path(member))
      git(this.path(member), 'init', '--quiet')
      this.commit(member, 'start.txt', `${member} start\n`)
    }
    this.workstreams.seedScope({
      scopeId,
      projectKey: FIXTURE_PROJECT,
      workerLimit: 16,
      members: MEMBERS.map((member) => ({
        memberKey: member,
        workspaceId: `worktree:${member}`,
        hostId: 'local',
        repoId: `repo-${member}`,
        label: member,
        kind: 'git' as const,
        ownership: 'owned' as const,
        remote: false
      }))
    })
    const opened = this.open()
    this.db = opened.db
    this.runs = opened.runs
    this.engine = opened.engine
    const library = new DefinitionLibrary(this.db, { persistFiles: false })
    const created = library.create(FIXTURE_PROJECT, {
      id: definition.id,
      name: definition.name,
      starter: 'blank',
      actor: 'owner'
    })
    library.saveDefinition(FIXTURE_PROJECT, {
      definition,
      expectedRevision: created.revision,
      actor: 'owner'
    })
    if (keepContent) {
      saveReplaySettings(
        this.db,
        FIXTURE_PROJECT,
        { keepContent: true, retentionDays: 30 },
        Date.now()
      )
    }
  }

  private open() {
    const db = new PipelinesDb(join(this.directory, 'profile'))
    const runs = new PipelineRunStore(db)
    const engine = new PipelineEngine({
      runs,
      library: new DefinitionLibrary(db, { persistFiles: false }),
      scope: createFakeScopePort(this.workstreams),
      gates: this.gates
    })
    return { db, runs, engine }
  }

  /** Closes the database and opens it again, as a restarted plugin does. */
  restart(): void {
    this.db.close()
    Object.assign(this, this.open())
  }

  dispose(): void {
    this.db.close()
    rmSync(this.directory, { recursive: true, force: true })
  }

  path(member: string): string {
    return join(this.directory, member)
  }

  head(member: Member): string {
    return git(this.path(member), 'rev-parse', 'HEAD')
  }

  commit(member: Member, file: string, content: string): string {
    writeFileSync(join(this.path(member), file), content)
    git(this.path(member), 'add', '--all')
    git(this.path(member), 'commit', '--quiet', '-m', `Change ${file}`)
    return this.head(member)
  }

  /** The host's snapshot port over these repositories, with its 32 KiB output limit. */
  readonly gates: GateExecutionPorts = {
    readWorkspaceState: async ({ workspaceId }) => {
      this.hostCalls += 1
      const cwd = this.path(workspaceId.replace('worktree:', ''))
      return {
        state: 'git',
        headOid: git(cwd, 'rev-parse', 'HEAD'),
        dirty: git(cwd, 'status', '--porcelain') !== '',
        dirtyPaths: [],
        branch: 'main',
        activeSessions: 0
      }
    },
    runSnapshot: async ({ workspaceId, baseRef, command }) => {
      this.hostCalls += 1
      const cwd = this.path(workspaceId.replace('worktree:', ''))
      const head = git(cwd, 'rev-parse', 'HEAD')
      const snapshot = mkdtempSync(join(this.directory, 'snapshot-'))
      git(cwd, 'worktree', 'add', '--quiet', '--detach', '--force', snapshot, baseRef ?? head)
      const result = spawnSync('/bin/sh', ['-c', command], { cwd: snapshot, encoding: 'utf8' })
      git(cwd, 'worktree', 'remove', '--force', snapshot)
      return {
        status: 'completed',
        exitCode: result.status,
        timedOut: false,
        stdout: result.stdout.slice(-32 * 1024),
        stderr: result.stderr.slice(-32 * 1024),
        headBefore: head,
        headAfter: head,
        sourceChanged: false,
        durationMs: 5
      }
    }
  }

  async launch(stageId: string, memberKey: Member, role: 'work' | 'check' | 'fix') {
    this.launches += 1
    const launched = await this.engine.launchStageWorker(FIXTURE_PROJECT, {
      runId: this.runId,
      stageId,
      memberKey,
      role,
      operationId: `launch-${this.launches}`,
      enabledAgents: [{ agent: 'claude', defaultModel: 'opus', isStructuredNativeChat: true }],
      ...(stageId === 'build' && memberKey === 'service' && this.launches === 1
        ? {
            resources: [
              {
                source: { provider: 'lab.resources', id: 'api-guide' },
                role: 'reference',
                revision: 'v7',
                range: 'L1-L20',
                manifestDigest: null,
                content: { state: 'retained' as const, body: 'Guide at v7' }
              },
              {
                source: { provider: 'lab.resources', id: 'brand-book' },
                role: 'reference',
                revision: 'v2',
                range: null,
                manifestDigest: 'd'.repeat(64),
                content: { state: 'not-supplied' as const }
              }
            ]
          }
        : {})
    })
    if (launched.status !== 'started') {
      throw new Error('The fixture agent did not start')
    }
    return launched.sessionId
  }

  /** Starts a run of other stages in place of the usual two. */
  async start(stages: z.input<typeof pipelineDefinitionSchema>['stages']): Promise<void> {
    const library = new DefinitionLibrary(this.db, { persistFiles: false })
    library.saveDefinition(FIXTURE_PROJECT, {
      definition: pipelineDefinitionSchema.parse({ ...definition, stages }),
      expectedRevision: library.get(FIXTURE_PROJECT, definition.id)?.revision ?? 0,
      actor: 'owner'
    })
    const { runId } = await this.engine.apply(FIXTURE_PROJECT, {
      scopeId,
      pipelineId: definition.id,
      operationId: 'start-stages',
      goal: 'Ship the shop.'
    })
    this.runId = runId
  }

  async advance(stageId: string, handoffNote?: string) {
    const { outcome } = await this.engine.advanceStage(FIXTURE_PROJECT, {
      runId: this.runId,
      stageId,
      handoffNote
    })
    return outcome
  }

  /**
   * Build fails once for the service and is retried. Two reviewers of the same commits report the
   * same finding, the service is fixed, and the next review passes.
   */
  async play(): Promise<void> {
    const run = await this.engine.apply(FIXTURE_PROJECT, {
      scopeId,
      pipelineId: definition.id,
      operationId: 'start-ship',
      goal: `Ship the shop. The token is ${SEEDED_SECRET}`,
      launchContext: {
        acceptanceCriteria: 'Orders are saved.',
        lineage: { purpose: 'replay', parentRunId: 'run_original' },
        requirements: {
          source: 'lab.objectives',
          id: 'shop-orders',
          revision: 'r1',
          digest: '1'.repeat(64),
          snapshot: { id: 'shop-orders@r1', digest: '1'.repeat(64) },
          criteria: [
            { id: 'orders-saved', stages: ['review'] },
            { id: 'orders-listed', stages: [] }
          ]
        }
      }
    })
    this.runId = run.runId
    await this.launch('build', 'service', 'work')
    await this.launch('build', 'web', 'work')
    this.commit('web', 'built.txt', 'web first change\n')
    this.commit('service', 'draft.txt', 'service first change\n')
    await this.advance('build', `First hand-over ${AUDIT_ONLY_MARKER}`)
    await this.launch('build', 'service', 'work')
    this.commit('service', 'built.txt', 'service retry change\n')
    await this.advance('build')

    const rejection = {
      status: 'fail' as const,
      summary: `Orders vanish ${AUDIT_ONLY_MARKER}`,
      reviewedHeadOid: this.head('service'),
      findingKeys: [
        {
          id: 'orders-lost',
          expected: 'A saved order is listed.',
          observed: `The list is empty ${AUDIT_ONLY_MARKER} -----BEGIN RSA PRIVATE KEY-----`,
          reproduction: 'Save an order, then list orders.',
          criterion: 'orders-saved'
        }
      ]
    }
    for (let reviewer = 0; reviewer < 2; reviewer += 1) {
      const bySessionId = await this.launch('review', 'service', 'check')
      await this.engine.recordVerdict(FIXTURE_PROJECT, {
        runId: this.runId,
        stageId: 'review',
        memberKey: 'service',
        bySessionId,
        ...rejection
      })
    }
    const webReviewer = await this.launch('review', 'web', 'check')
    await this.recordPass('web', webReviewer)
    await this.advance('review')
    await this.launch('review', 'service', 'fix')
    this.commit('service', 'orders.txt', 'service review fix\n')
    await this.recordPass('service', await this.launch('review', 'service', 'check'))
    await this.advance('review')
  }

  private async recordPass(memberKey: Member, bySessionId: string): Promise<void> {
    await this.engine.recordVerdict(FIXTURE_PROJECT, {
      runId: this.runId,
      stageId: 'review',
      memberKey,
      bySessionId,
      status: 'pass',
      summary: 'Looks right.',
      reviewedHeadOid: this.head(memberKey)
    })
  }

  async readDiffs(): Promise<void> {
    await readWaitingDiffs(
      FIXTURE_PROJECT,
      { runs: this.runs, gates: this.gates },
      Date.now() + 60_000
    )
  }

  /** A whole artifact body, put together from its pages. */
  body(artifactId: string): string {
    const chunks: Buffer[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = this.runs.replay.artifacts.read(FIXTURE_PROJECT, artifactId, offset)
      if (page?.state !== 'available') {
        throw new Error(`Artifact ${artifactId} is ${page?.reason ?? 'missing'}`)
      }
      chunks.push(Buffer.from(page.base64, 'base64'))
      offset = page.nextOffset
    }
    return Buffer.concat(chunks).toString('utf8')
  }
}
