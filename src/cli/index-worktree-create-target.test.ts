import { describe, expect, it } from 'vitest'
import {
  callMock,
  calledMethods,
  createParams,
  created,
  expectUsageError,
  listEnvironmentsMock,
  listing,
  logged,
  stdout,
  projectSetup,
  rejectNext,
  reply,
  run,
  runtimeClientConstructorMock,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'

const CREATE = 'worktree create --name feature --no-parent --json'
const LOCAL = projectSetup({ id: 'setup-local', repoId: 'repo-local' })
const GPU = projectSetup({
  id: 'setup-gpu',
  hostId: 'runtime:gpu',
  repoId: 'repo-gpu',
  path: '/srv/quirky'
})
const GPU_CREATED = created('/srv/quirky/feature', 'feature', 'repo-gpu')
const SCALP = projectSetup({
  id: 'setup-local',
  repoId: 'repo-local',
  projectId: 'github:stablyai/scalp-it',
  path: '/tmp/scalp-it',
  displayName: 'scalp-it'
})
const SCALP_CREATED = created('/tmp/scalp-it/feature', 'feature', 'repo-local')
const QUIRKY_PROJECT = {
  id: 'github:stablyai/orca',
  displayName: 'Quirky',
  badgeColor: '#7c3aed',
  sourceRepoIds: ['repo-1'],
  createdAt: 1,
  updatedAt: 1
}

const createdOn = (repo: string) => expect.objectContaining({ repo })

describe('quirky worktree create project and host targets', () => {
  useCli()

  it('resolves project and host flags to the matching repo for worktree.create', async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'gpu')
    reply({ setups: [LOCAL, GPU] }, GPU_CREATED)

    await run(`${CREATE} --project github:stablyai/orca --host runtime:gpu`)

    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(null, 'gpu')
    expect(callMock).toHaveBeenNthCalledWith(1, 'projectHostSetup.list')
    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('feature', { repo: 'id:repo-gpu', repoHostId: 'runtime:gpu', noParent: true })
    )
  })

  it('resolves project-host-setup directly for worktree.create', async () => {
    reply({ setups: [GPU] }, GPU_CREATED)

    await run(`${CREATE} --project-host-setup setup-gpu`)

    expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.create', createdOn('id:repo-gpu'))
  })

  // Why: swallowing every project.list failure made a network blip or a permission error
  // indistinguishable from "no project by that name", and the caller was then told their project
  // was not set up on any host.
  it('surfaces a project.list failure instead of reporting the project as not set up', async () => {
    reply({ setups: [LOCAL] })
    rejectNext('internal_error', 'project store offline')

    await run(`${CREATE} --project scalp-it`)

    expect(stdout()).toContain('project store offline')
    expect(stdout()).not.toContain('Project is not set up')
    expect(calledMethods()).not.toContain('worktree.create')
    expect(process.exitCode).toBe(1)
  })

  // Why: the legacy fallback matches a repo folder name, and two projects can hold repos with the
  // same folder name. Selecting either would target a project the caller never named.
  it('refuses a legacy display-name match that spans two projects', async () => {
    reply({
      setups: [
        { ...SCALP, id: 'setup-a', repoId: 'repo-a', projectId: 'github:acme/scalp-it' },
        { ...SCALP, id: 'setup-b', repoId: 'repo-b', projectId: 'gitlab:other/scalp-it' }
      ]
    })
    rejectNext('method_not_found', 'Unknown method: project.list')

    await run(`${CREATE} --project scalp-it`)

    expect(stdout()).toContain('2 projects have a setup named that')
    expect(stdout()).toContain('github:acme/scalp-it')
    expect(stdout()).toContain('gitlab:other/scalp-it')
    expect(calledMethods()).not.toContain('worktree.create')
    expect(process.exitCode).toBe(2)
  })

  // Only a version gap earns the weaker match against the setup's own display name.
  it('falls back to the setup display name when the server has no project.list', async () => {
    reply({ setups: [SCALP] })
    rejectNext('method_not_found', 'Unknown method: project.list')
    reply(SCALP_CREATED)

    await run(`${CREATE} --project scalp-it`)

    expect(callMock).toHaveBeenNthCalledWith(3, 'worktree.create', createdOn('id:repo-local'))
  })

  // Why: the reported failure. `quirky project list` shows the display name, so that is what gets
  // typed; matching the provider-scoped projectId alone reported "not set up" for a project that
  // was sitting right there, and blamed the missing --host for it.
  it('resolves --project by display name and infers the only host it is set up on', async () => {
    reply(
      { setups: [SCALP] },
      { projects: [{ id: 'github:stablyai/scalp-it', displayName: 'scalp-it' }] },
      SCALP_CREATED
    )

    await run(`${CREATE} --project scalp-it`)

    expect(callMock).toHaveBeenNthCalledWith(1, 'projectHostSetup.list')
    expect(callMock).toHaveBeenNthCalledWith(2, 'project.list')
    expect(callMock).toHaveBeenNthCalledWith(3, 'worktree.create', createdOn('id:repo-local'))
  })

  // Why: a project that matched nothing used to be reported as a host problem.
  it('reports an unknown project as a project miss, not a host one', async () => {
    reply({ setups: [] }, { projects: [] })

    await run(`${CREATE} --project nope`)

    expect(stdout()).toContain('No ready setup found for --project nope on any host.')
    expect(stdout()).not.toContain('selected host')
    expect(process.exitCode).toBe(2)
  })

  // Why: one host is not a choice. Two are, and picking one would create the worktree on a
  // machine the caller never named.
  it('asks which host only when the project is set up on more than one', async () => {
    reply({ setups: [LOCAL, GPU] })

    await run(`${CREATE} --project github:stablyai/orca`)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(stdout()).toContain('it is set up on 2 hosts')
    expect(stdout()).toContain('--host local')
    expect(stdout()).toContain('--host runtime:gpu')
    expect(process.exitCode).toBe(2)
  })

  // Why: `quirky host list` prints `trader-local`, so that is what gets typed. Only the generated
  // `ssh:ssh-<timestamp>-<random>` spelling used to be accepted.
  it('accepts the host alias that `quirky host list` prints', async () => {
    const trader = projectSetup({
      id: 'setup-trader',
      hostId: 'ssh:ssh-1783599077486-fyasux',
      repoId: 'repo-trader',
      path: '/home/trader/quirky'
    })
    reply(
      { targets: [{ id: 'ssh-1783599077486-fyasux', label: 'trader-local' }] },
      { setups: [LOCAL, trader] },
      created('/home/trader/quirky/feature', 'feature', 'repo-trader')
    )

    await run(`${CREATE} --project github:stablyai/orca --host trader-local`)

    expect(callMock).toHaveBeenNthCalledWith(1, 'ssh.listTargetSummaries')
    expect(callMock).toHaveBeenNthCalledWith(3, 'worktree.create', createdOn('id:repo-trader'))
  })

  it('rejects mixing repo and project target flags on worktree.create', async () => {
    await expectUsageError(
      'worktree create --repo id:repo-local --project github:stablyai/orca --name feature --json',
      'Choose either --repo or project target flags, not both.'
    )
  })
})

describe('quirky worktree create carries the selected host', () => {
  useCli()

  // Why one repo id on two setups: a project copied between hosts keeps its id (Codex review 6 #6).
  const TWINS = [
    { ...LOCAL, id: 'setup-1', repoId: 'repo-1' },
    { ...GPU, id: 'setup-1', repoId: 'repo-1' }
  ]
  const queueCreate = () =>
    reply({ setups: TWINS }, created('/tmp/quirky/feature', 'feature', 'repo-1'))
  const onLocal = expect.objectContaining({ repo: 'id:repo-1', repoHostId: 'local' })

  it.each([
    [
      'sends the host --project --host chose, not just the repo id',
      '--project github:stablyai/orca'
    ],
    [
      'applies --host to a --project-host-setup id that repeats across hosts',
      '--project-host-setup setup-1'
    ]
  ])('%s', async (_name, target) => {
    queueCreate()

    await run(`${CREATE} ${target} --host local`)

    expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.create', onLocal)
  })

  it('asks for --host when a repeated --project-host-setup id names two hosts', async () => {
    queueCreate()

    await run(`${CREATE} --project-host-setup setup-1`)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(stdout()).toContain('Ambiguous --project-host-setup setup-1')
    expect(process.exitCode).toBe(2)
  })

  it('checks a GitLab link against the repo on the selected host', async () => {
    reply(
      { setups: TWINS },
      {
        repo: { id: 'repo-1', gitRemoteIdentity: { remoteUrl: 'https://gitlab.com/acme/app.git' } }
      },
      created('/tmp/quirky/feature', 'feature', 'repo-1')
    )

    await run(
      `${CREATE} --project github:stablyai/orca --host local --gitlab-mr https://gitlab.com/acme/app/-/merge_requests/5`
    )

    expect(callMock).toHaveBeenNthCalledWith(2, 'repo.show', {
      repo: 'id:repo-1',
      repoHostId: 'local'
    })
    expect(callMock).toHaveBeenNthCalledWith(3, 'worktree.create', onLocal)
  })

  it('names the host when a --project-host-setup id is missing there', async () => {
    reply({ setups: [TWINS[1]] })

    await run(`${CREATE} --project-host-setup setup-1 --host local`)

    expect(stdout()).toContain('not ready or was not found: setup-1 on local')
  })

  it('keeps --repo selector-only', async () => {
    reply(listing(worktree()), { worktree: worktree('/tmp/repo/feature', 'feature') })

    await run('worktree create --repo id:repo-1 --name f --json')

    expect(callMock.mock.calls[1]?.[1]).not.toHaveProperty('repoHostId')
  })
})

// Why: #30367 — the names `quirky project list` and `quirky host list` print were rejected by the
// commands that take --project and --host; only the generated ids worked.
describe('quirky cli project and host names', () => {
  useCli()

  // Why: the issue's own repro — the names `quirky project list` and `quirky host list` print were
  // rejected, and only the generated ids worked.
  it('filters project setups by the display name and host name the list commands print', async () => {
    const simnode = projectSetup({
      id: 'setup-simnode',
      projectId: 'github:younghwan91/scalp-it',
      hostId: 'ssh:ssh-1789189705224-tq82n1',
      repoId: 'repo-simnode',
      path: '/home/young/git/scalp-it',
      displayName: 'scalp-it'
    })
    reply(
      { targets: [{ id: 'ssh-1789189705224-tq82n1', label: 'simnode-local' }] },
      {
        setups: [
          simnode,
          {
            ...simnode,
            id: 'setup-other',
            projectId: 'github:stablyai/orca',
            repoId: 'repo-other',
            path: '/home/young/git/quirky',
            displayName: 'quirky'
          }
        ]
      },
      {
        projects: [
          { ...QUIRKY_PROJECT, id: 'github:younghwan91/scalp-it', displayName: 'Scalp It' },
          QUIRKY_PROJECT
        ]
      }
    )

    await run(['project', 'setups', '--project', 'scalp it', '--host', 'simnode-local'])

    expect(logged()).toContain('setup-simnode')
    expect(logged()).not.toContain('setup-other')
  })

  it('refuses a project display name two projects share instead of guessing', async () => {
    reply(
      { setups: [] },
      { projects: [QUIRKY_PROJECT, { ...QUIRKY_PROJECT, id: 'repo:second-quirky' }] }
    )

    await run('project setups --project quirky --json')

    expect(stdout()).toContain('Ambiguous --project quirky')
    expect(stdout()).toContain('--project repo:second-quirky')
    expect(process.exitCode).toBe(2)
  })

  it('sends the project id when a setup command names the project by display name', async () => {
    reply({ targets: [] }, { projects: [QUIRKY_PROJECT] }, { result: {} })

    await run([
      'project',
      'setup-create',
      '--project',
      'Quirky',
      '--host',
      'this machine',
      '--json'
    ])

    expect(callMock).toHaveBeenCalledWith(
      'projectHostSetup.create',
      expect.objectContaining({ projectId: 'github:stablyai/orca', hostId: 'local' })
    )
  })

  // Why: a project whose only setup is not ready must not fall through to another project whose
  // display name happens to equal the id that was typed.
  it('keeps an exact project id even when another project is named that id', async () => {
    const pending = projectSetup({
      id: 'setup-pending',
      projectId: 'repo:alpha',
      repoId: 'repo-alpha',
      path: '/tmp/alpha',
      displayName: 'alpha',
      setupState: 'setting-up'
    })
    const impostor = projectSetup({
      id: 'setup-impostor',
      projectId: 'repo:beta',
      repoId: 'repo-beta',
      path: '/tmp/beta',
      displayName: 'repo:alpha'
    })
    reply(
      { setups: [pending, impostor] },
      {
        projects: [
          { ...QUIRKY_PROJECT, id: 'repo:alpha', displayName: 'alpha' },
          { ...QUIRKY_PROJECT, id: 'repo:beta', displayName: 'repo:alpha' }
        ]
      }
    )

    await run('worktree create --project repo:alpha --name x --no-parent --json')

    expect(calledMethods()).not.toContain('worktree.create')
    expect(stdout()).toContain('No ready setup found for --project repo:alpha')
  })
})
