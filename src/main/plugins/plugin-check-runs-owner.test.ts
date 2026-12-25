import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitRunner from '../git/runner'
import type { Repo } from '../../shared/repo-types'
import { checkRunsOwner } from './plugin-check-runs-owner'
import { createExecutionSnapshotsHost } from './plugin-execution-snapshot-owner'

type Cli = (args: string[]) => Promise<{ stdout: string; stderr: string }>
const { gh, glab } = vi.hoisted(() => ({ gh: vi.fn<Cli>(), glab: vi.fn<Cli>() }))
vi.mock('../git/runner', async (original) => ({
  ...(await original<typeof GitRunner>()),
  ghExecFileAsync: gh,
  glabExecFileAsync: glab
}))

const HEAD = 'a'.repeat(40)
const WORKSPACE = { projectKey: 'project:service', workspaceId: 'worktree:tree-1' }

let root = ''
let work = ''
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-C', cwd, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim()

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-check-runs-'))
  work = join(root, 'work')
  execFileSync('git', ['init', '--quiet', '--initial-branch=task', work])
  gh.mockReset()
  glab.mockReset()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function owner() {
  const repo: Repo = {
    id: 'repo-1',
    path: work,
    displayName: 'Service',
    badgeColor: '',
    addedAt: 0
  }
  return checkRunsOwner(
    { getRepo: () => repo },
    {
      showTerminalWorkspaceLaunchScope: async () => ({ path: work })
    },
    createExecutionSnapshotsHost({
      profileDirectory: root,
      resolveWorkspace: async () => ({ kind: 'git', path: work, remote: false }),
      countActiveSessions: () => 0
    })
  )
}

/** Answers each API path from recorded shapes and refuses everything else. */
function answer(cli: typeof gh, routes: Record<string, unknown>) {
  cli.mockImplementation(async (args) => {
    const path = args.at(-1) ?? ''
    if (path === 'rate_limit') {
      return { stdout: JSON.stringify({ resources: {} }), stderr: '' }
    }
    const route = Object.keys(routes).find((prefix) => path.startsWith(prefix))
    if (!route) {
      throw new Error(`HTTP 404: ${path}`)
    }
    const body = JSON.stringify(routes[route])
    return {
      stdout: args.includes('-i') ? `HTTP/2.0 200 OK\nx-next-page: \n\n${body}` : body,
      stderr: ''
    }
  })
}

/** The request paths, once every call is proven to be a plain read. */
function readPaths(cli: typeof gh) {
  const calls = cli.mock.calls.map(([args]) => args)
  for (const args of calls) {
    expect(args[0]).toBe('api')
    expect(args).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^(-X|--method|-f|-F|--input)/)])
    )
  }
  return calls.map((args) => args.at(-1)).filter((path) => path !== 'rate_limit')
}

describe('a GitHub check', () => {
  const run = {
    repoId: 'repo-1',
    provider: 'github-actions' as const,
    repository: 'github.com/acme/service',
    runId: '900'
  }
  const RUN = 'repos/acme/service/actions/runs/900/jobs'
  const COMMIT = `repos/acme/service/commits/${HEAD}/check-runs`
  const checkRun = (runId = 900) => ({
    id: 71,
    name: 'verify',
    status: 'in_progress',
    conclusion: null,
    details_url: `https://github.com/acme/service/actions/runs/${runId}/job/71`
  })
  const actionsJob = (overrides = {}) => ({
    id: 71,
    name: 'verify',
    run_attempt: 2,
    head_sha: HEAD,
    status: 'completed',
    conclusion: 'success',
    steps: [{ name: 'test' }],
    ...overrides
  })

  beforeEach(() => git(work, 'remote', 'add', 'origin', 'https://github.com/acme/service.git'))

  it('is found with its run, attempt and revision, using reads alone', async () => {
    answer(gh, { [COMMIT]: { check_runs: [checkRun()] }, [RUN]: { jobs: [actionsJob()] } })
    expect(await owner().findCheck('repo-1', { revision: HEAD, check: 'verify' })).toEqual({
      state: 'found',
      run,
      seen: {
        id: '71',
        name: 'verify',
        attempt: 2,
        revision: HEAD,
        status: 'passed',
        reason: null
      }
    })
    expect(readPaths(gh)).toHaveLength(2)
  })

  it.each([
    ['is missing', [], 'check_not_found'],
    ['ran in two runs', [checkRun(900), checkRun(901)], 'check_ambiguous'],
    [
      'comes from an app with no run',
      [{ ...checkRun(), details_url: 'https://ci.example.com/1' }],
      'run_unidentified'
    ]
  ])('is unsupported when it %s', async (_name, check_runs, reason) => {
    answer(gh, { [COMMIT]: { check_runs }, [RUN]: { jobs: [actionsJob()] } })
    expect(await owner().findCheck('repo-1', { revision: HEAD, check: 'verify' })).toEqual({
      state: 'unsupported',
      reason
    })
  })

  it('is unavailable, not missing, during an outage', async () => {
    answer(gh, {})
    expect(await owner().findCheck('repo-1', { revision: HEAD, check: 'verify' })).toEqual({
      state: 'unsupported',
      reason: 'provider_unavailable'
    })
  })

  it.each([
    ['failure', [{ name: 'test' }], 'failed', null],
    ['failure', [], 'unavailable', 'infrastructure_no_runner'],
    ['startup_failure', [], 'unavailable', 'infrastructure_startup_failure'],
    ['neutral', [], 'skipped', 'neutral'],
    ['something_new', [], 'unavailable', 'conclusion_unknown']
  ])('that ends as %s with steps %j reads as %s', async (conclusion, steps, status, reason) => {
    answer(gh, { [RUN]: { jobs: [actionsJob({ conclusion, steps })] } })
    expect(await owner().readRun(run)).toMatchObject({ checks: [{ status, reason }] })
    expect(readPaths(gh)).toHaveLength(1)
  })
})

it('refuses a check on a forge with no adapter', async () => {
  git(work, 'remote', 'add', 'origin', 'https://bitbucket.org/acme/service.git')
  expect(await owner().findCheck('repo-1', { revision: HEAD, check: 'verify' })).toEqual({
    state: 'unsupported',
    reason: 'provider_unsupported'
  })
})

it('numbers GitLab retries and tells a runner failure from a test failure', async () => {
  git(work, 'remote', 'add', 'origin', 'https://gitlab.com/acme/service.git')
  const gitLabJob = (id: number, overrides = {}) => ({
    id,
    name: 'verify',
    status: 'failed',
    failure_reason: 'script_failure',
    pipeline: { id: 900, sha: HEAD },
    ...overrides
  })
  answer(glab, {
    [`projects/acme%2Fservice/repository/commits/${HEAD}/statuses`]: [
      { id: 72, name: 'verify', pipeline_id: 900 }
    ],
    'projects/acme%2Fservice/pipelines/900/jobs?include_retried=true&per_page=100': [
      gitLabJob(72, { failure_reason: 'runner_system_failure' }),
      gitLabJob(71)
    ]
  })
  const found = await owner().findCheck('repo-1', { revision: HEAD, check: 'verify' })
  expect(found).toMatchObject({
    state: 'found',
    run: { provider: 'gitlab-ci', repository: 'gitlab.com/acme/service', runId: '900' },
    seen: {
      id: '72',
      attempt: 2,
      status: 'unavailable',
      reason: 'infrastructure_runner_system_failure'
    }
  })
  readPaths(glab)
})

it('sees a force-push, a local change and an unreachable remote', async () => {
  const remote = join(root, 'remote.git')
  execFileSync('git', ['init', '--quiet', '--bare', remote])
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'first')
  git(work, 'remote', 'add', 'origin', remote)
  const head = git(work, 'rev-parse', 'HEAD')
  const read = () => owner().readWorkspace(WORKSPACE)
  expect(await read()).toEqual({ state: 'git', head, clean: true, published: null })

  git(work, 'push', '--quiet', '-u', 'origin', 'task')
  expect(await read()).toEqual({ state: 'git', head, clean: true, published: head })

  const replaced = git(work, 'commit-tree', `${head}^{tree}`, '-m', 'replaced')
  git(work, 'push', '--quiet', '--force', remote, `${replaced}:refs/heads/task`)
  writeFileSync(join(work, 'edited.txt'), 'edited')
  expect(await read()).toEqual({ state: 'git', head, clean: false, published: replaced })

  rmSync(remote, { recursive: true })
  expect(await read()).toEqual({ state: 'unavailable', reason: 'published_head_unreadable' })
})

it('sees a force-push to the fork that a branch pushes to', async () => {
  const fork = join(root, 'fork.git')
  execFileSync('git', ['init', '--quiet', '--bare', fork])
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'first')
  git(work, 'remote', 'add', 'origin', join(root, 'never-read.git'))
  git(work, 'remote', 'add', 'fork', fork)
  git(work, 'config', 'remote.pushDefault', 'fork')
  git(work, 'config', 'branch.task.remote', 'origin')
  git(work, 'config', 'branch.task.merge', 'refs/heads/main')
  const replaced = git(work, 'commit-tree', 'HEAD^{tree}', '-m', 'replaced')
  git(work, 'push', '--quiet', 'fork', `${replaced}:refs/heads/task`)
  expect(await owner().readWorkspace(WORKSPACE)).toMatchObject({
    state: 'git',
    head: git(work, 'rev-parse', 'HEAD'),
    published: replaced
  })
})
