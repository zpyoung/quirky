import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FEATURE_STARTER_YAML } from '../../shared/fork-workstreams/pipeline-starters'
import { parsePipelineYaml } from '../../shared/fork-workstreams/pipeline-yaml'
import type { WorkstreamStageLaunchParams } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import {
  createHarness,
  MEMBER_API,
  MEMBER_FOLDER,
  MEMBER_WEB,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'

const cleanups: (() => void)[] = []
const gitMember: Member = {
  hostId: 'local',
  workspaceKey: MEMBER_API,
  ownership: 'owned',
  repoIdentity: 'repo-api',
  branch: 'feature',
  addedAt: '2026-12-07T09:50:00.000Z',
  addedBy: 'orchestrator'
}
const folderMember: Member = {
  ...gitMember,
  workspaceKey: MEMBER_FOLDER,
  repoIdentity: null,
  branch: null
}
const peerMember: Member = { ...gitMember, workspaceKey: MEMBER_WEB, hostId: 'runtime:devbox' }
const peerFolder: Member = { ...folderMember, hostId: peerMember.hostId }
const pass = { verdict: 'pass' as const, summary: 'Spec is ready', findingKeys: [] }

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Reviewer Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args
    ],
    { cwd, encoding: 'utf8' }
  ).trim()
}

async function openTechSpec({
  members = [gitMember],
  continueSession = false
}: {
  members?: Member[]
  continueSession?: boolean
} = {}) {
  const h = createHarness({ members, useRealGitHead: true })
  cleanups.push(h.cleanup)
  if (members.includes(gitMember)) {
    const repo = join(h.tempRoot, 'repo')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'commit', '--allow-empty', '-qm', 'Base')
    git(repo, 'worktree', 'add', '-qb', 'feature', h.apiDir)
  }
  const { definition, issues } = parsePipelineYaml('feature', FEATURE_STARTER_YAML)
  if (!definition) {
    throw new Error(JSON.stringify(issues))
  }
  const spec = definition.stages.find((stage) => stage.id === 'tech-spec')!
  spec.continueSession = continueSession
  if (continueSession) {
    spec.cast = { primary: { kind: 'agent', agent: 'claude' }, fallbacks: [] }
  }
  h.library.feature!.definition = definition
  await h.pipelines.apply('ws_1', { pipelineId: 'feature', startStageId: 'tech-spec' }, USER_CALLER)
  const launch = (
    role: WorkstreamStageLaunchParams['role'],
    memberWorkspaceKey?: WorkstreamStageLaunchParams['memberWorkspaceKey']
  ) => h.pipelines.launchSession('ws_1', { role, brief: role, memberWorkspaceKey }, ORCH_CALLER)
  const stage = () => h.getWorkstream().pipelineRun!.stages['tech-spec']!
  const verdict = (sessionId: string) =>
    h.pipelines.recordVerdict('ws_1', pass, { agentSessionId: sessionId })
  return { h, launch, stage, verdict }
}

function commitSpec(apiDir: string): string {
  git(apiDir, 'add', 'tech.md')
  git(apiDir, 'commit', '-qm', 'Tech spec')
  return git(apiDir, 'rev-parse', 'HEAD')
}

describe('Reviewer launch preflight', () => {
  it.each(['untracked', 'staged'])(
    'refuses %s work without starting a check, then reviews the clean commit',
    async (state) => {
      const { h, launch, stage, verdict } = await openTechSpec()
      const author = await launch('work')
      if (!author.ok) {
        throw new Error('Expected a spec author.')
      }
      expect(h.launchedWorkers[0]?.brief).toContain(
        'Commit tech.md and any related changes before requesting review'
      )
      const file = join(h.apiDir, 'tech.md')
      writeFileSync(file, 'Draft spec\n')
      if (state === 'staged') {
        git(h.apiDir, 'add', 'tech.md')
      }
      const before = h.getWorkstream()
      const signals = [...h.signals]
      const status = git(h.apiDir, 'status', '--porcelain=v1', '--untracked-files=all')
      await expect(launch('check')).rejects.toMatchObject({
        reason: 'member_commit_first',
        message: expect.stringContaining('Resume the author'),
        data: { memberKey: MEMBER_API, hostId: 'local' }
      })
      expect(h.getWorkstream()).toEqual(before)
      expect(h.signals).toEqual(signals)
      expect(h.launchedWorkers.map((worker) => worker.sessionId)).toEqual([
        author.binding.sessionId
      ])
      expect(h.sentTurns).toEqual([])
      expect(h.stoppedSessions).toEqual([])
      expect(git(h.apiDir, 'status', '--porcelain=v1', '--untracked-files=all')).toBe(status)
      expect(readFileSync(file, 'utf8')).toBe('Draft spec\n')

      const head = commitSpec(h.apiDir)
      const check = await launch('check')
      if (!check.ok) {
        throw new Error('Expected a reviewer after committing the spec.')
      }
      await expect(verdict(author.binding.sessionId)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await expect(h.pipelines.recordVerdict('ws_1', pass, ORCH_CALLER)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await expect(
        h.pipelines.recordVerdict(
          'ws_1',
          { ...pass, relayedFrom: check.binding.sessionId },
          ORCH_CALLER
        )
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await verdict(check.binding.sessionId)
      expect(stage()).toMatchObject({
        relaunches: 0,
        verdicts: [
          {
            bySessionId: check.binding.sessionId,
            status: 'pass',
            headByMember: { [MEMBER_API]: head }
          }
        ]
      })
    }
  )

  it.each(['untracked edit after launch', 'clean commit during launch'])(
    'refuses a stale checker after an intervening %s',
    async (mutation) => {
      const { h, launch, stage, verdict } = await openTechSpec()
      const file = join(h.apiDir, 'tech.md')
      if (mutation === 'clean commit during launch') {
        h.setOnLaunchWorker(() => {
          writeFileSync(file, 'New revision\n')
          commitSpec(h.apiDir)
        })
      }
      const check = await launch('check')
      if (!check.ok) {
        throw new Error('Expected a checker to start on the clean worktree.')
      }
      if (mutation === 'untracked edit after launch') {
        writeFileSync(file, 'New revision\n')
      }
      await expect(verdict(check.binding.sessionId)).rejects.toMatchObject({
        reason: 'verdict_from_author',
        message: expect.stringContaining('relaunch a fresh check')
      })
      expect(stage()).toMatchObject({ verdicts: [], sessions: [{ taintedAsAuthor: true }] })
      if (mutation === 'untracked edit after launch') {
        commitSpec(h.apiDir)
      }
      await expect(verdict(check.binding.sessionId)).rejects.toMatchObject({
        reason: 'verdict_from_author'
      })
      h.setOnLaunchWorker(null)
      const retry = await launch('check')
      if (!retry.ok) {
        throw new Error('Expected a fresh checker to review the new commit.')
      }
      await verdict(retry.binding.sessionId)
      expect(stage().verdicts).toMatchObject([
        { status: 'pass', bySessionId: retry.binding.sessionId }
      ])
    }
  )

  it('preserves the owner-authorized revision when its updated spec is still dirty', async () => {
    const { h, launch, stage, verdict } = await openTechSpec()
    const check = await launch('check')
    if (!check.ok) {
      throw new Error('Expected the initial checker.')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'Document recovery', findingKeys: ['recovery'] },
      { agentSessionId: check.binding.sessionId }
    )
    const decision = h
      .getWorkstream()
      .decisions!.find((entry) => entry.stage?.kind === 'round-cap')!
    await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })
    await h.decisions.answer(
      { id: 'ws_1', decisionId: decision.id, optionId: 'more-rounds' },
      USER_CALLER
    )
    await expect(launch('fix')).resolves.toMatchObject({ ok: true, binding: { round: 2 } })
    writeFileSync(join(h.apiDir, 'tech.md'), 'Revised spec\n')
    const before = h.getWorkstream()
    await expect(launch('check')).rejects.toMatchObject({ reason: 'member_commit_first' })
    expect(h.getWorkstream()).toEqual(before)
    expect(h.launchedWorkers.map((worker) => worker.role)).toEqual(['check', 'fix'])
    commitSpec(h.apiDir)
    const revised = await launch('check')
    if (!revised.ok) {
      throw new Error('Expected the approved re-review after committing.')
    }
    await verdict(revised.binding.sessionId)
    expect(stage()).toMatchObject({
      relaunches: 0,
      verdicts: [
        { status: 'fail', round: 1 },
        { status: 'pass', round: 2 }
      ]
    })
  })

  it('checks a scoped folder even when a different Git member is dirty', async () => {
    const { h, launch, stage, verdict } = await openTechSpec({ members: [gitMember, folderMember] })
    writeFileSync(join(h.apiDir, 'tech.md'), 'Git draft\n')
    const folder = join(h.tempRoot, 'notes')
    mkdirSync(folder)
    writeFileSync(join(folder, 'tech.md'), 'Folder spec\n')
    await expect(launch('check')).rejects.toMatchObject({ reason: 'member_commit_first' })
    const check = await launch('check', MEMBER_FOLDER)
    if (!check.ok) {
      throw new Error('Expected a check scoped to the folder.')
    }
    await verdict(check.binding.sessionId)
    expect(stage().verdicts).toMatchObject([
      { status: 'pass', memberKey: MEMBER_FOLDER, headByMember: {} }
    ])
  })

  it('uses a scoped peer Git fingerprint without treating a peer folder as dirty Git', async () => {
    const { h, launch, stage } = await openTechSpec({ members: [peerMember, peerFolder] })
    const hash = 'a'.repeat(64)
    h.peerStates.set(MEMBER_WEB, {
      head: 'peer-head',
      treeFingerprint: `peer-head:${hash}`,
      diffLines: null
    })
    const before = h.getWorkstream()
    await expect(launch('check', MEMBER_WEB)).rejects.toMatchObject({
      reason: 'member_commit_first',
      data: { memberKey: MEMBER_WEB, hostId: peerMember.hostId }
    })
    expect(h.getWorkstream()).toEqual(before)
    expect(h.launchedWorkers).toEqual([])
    h.peerStates.set(MEMBER_FOLDER, { head: '', treeFingerprint: hash, diffLines: null })
    const check = await launch('check', MEMBER_FOLDER)
    if (!check.ok) {
      throw new Error('Expected peer folder check.')
    }
    expect(check.binding.surface).toBe('terminal')
    await h.pipelines.recordVerdict(
      'ws_1',
      { ...pass, relayedFrom: check.binding.sessionId },
      ORCH_CALLER
    )
    expect(stage().verdicts).toMatchObject([
      { relayedBy: 'orchestrator', memberKey: MEMBER_FOLDER }
    ])
  })

  it('starts a fresh checker instead of continuing a known author', async () => {
    const { h, launch, stage, verdict } = await openTechSpec({ continueSession: true })
    const author = await launch('work')
    if (!author.ok) {
      throw new Error('Expected the previous work session.')
    }
    await h.mutateWorkstream((draft) => {
      const stages = draft.pipelineRun!.stages
      const previous = stages.brainstorm!
      previous.status = 'passed'
      previous.sessions = stages['tech-spec']!.sessions.splice(0)
      draft.authorship![MEMBER_API] = [
        {
          sessionId: author.binding.sessionId,
          agent: author.binding.agent,
          model: author.binding.model,
          family: author.binding.family,
          attributed: true,
          recordedAt: author.binding.startedAt
        }
      ]
    })
    const check = await launch('check')
    if (!check.ok) {
      throw new Error('Expected a checker using the same cast but a new session.')
    }
    expect(check.binding.agent).toBe(author.binding.agent)
    expect(check.binding.sessionId).not.toBe(author.binding.sessionId)
    expect(h.sentTurns).toEqual([])
    await verdict(check.binding.sessionId)
    expect(stage().verdicts).toMatchObject([
      { status: 'pass', bySessionId: check.binding.sessionId }
    ])
  })
})
