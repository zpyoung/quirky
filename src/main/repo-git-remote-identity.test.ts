import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from './git/runner'
import { detectGitRemoteIdentity, probeGitRemoteIdentity } from './repo-git-remote-identity'

vi.mock('./git/runner', () => ({ gitExecFileAsync: vi.fn() }))

const { execCommand, getConnection, getState, getTarget } = vi.hoisted(() => ({
  execCommand: vi.fn(),
  getConnection: vi.fn(),
  getState: vi.fn(),
  getTarget: vi.fn()
}))
vi.mock('./ssh/remote-exec/remote-exec-command', () => ({ execCommand }))
vi.mock('./ssh/targets/ssh-target-registry', () => ({
  getSshConnectionManager: () => ({ getConnection }),
  getSshTargetRegistryStore: () => ({ getTarget })
}))

const gitlabRemote = 'origin\tgit@gitlab.example.com:team/quirky.git (fetch)\n'
const gitlabIdentity = {
  canonicalKey: 'gitlab.example.com/team/quirky',
  remoteName: 'origin',
  remoteUrl: 'git@gitlab.example.com:team/quirky.git'
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('probeGitRemoteIdentity', () => {
  it('keeps the SSH identity without guessing a web address for a private host', async () => {
    vi.mocked(gitExecFileAsync).mockResolvedValue({ stdout: gitlabRemote, stderr: '' })

    await expect(probeGitRemoteIdentity('/repos/quirky', 'local')).resolves.toEqual({
      status: 'resolved',
      identity: gitlabIdentity,
      repositoryHomepages: []
    })
  })

  it('settles on no-remote when git answers with nothing usable', async () => {
    vi.mocked(gitExecFileAsync).mockResolvedValue({ stdout: '', stderr: '' })

    await expect(probeGitRemoteIdentity('/repos/quirky', 'local')).resolves.toEqual({
      status: 'no-remote',
      repositoryHomepages: []
    })
  })

  it('reports unavailable for an SSH host without a live connection', async () => {
    await expect(probeGitRemoteIdentity('/repos/quirky', 'ssh:builder')).resolves.toEqual({
      status: 'unavailable'
    })
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('reads an SSH repository on the live registered connection, never in the local cwd', async () => {
    const target = { id: 'builder', generation: 1 }
    const connection = { getState, getTarget: () => target }
    getTarget.mockReturnValue(target)
    getConnection.mockReturnValue(connection)
    getState.mockReturnValue({ status: 'connected' })
    execCommand.mockResolvedValue(
      'origin\thttps://user:clone-secret@gitlab.example.com/team/quirky.git (fetch)\n'
    )
    const controller = new AbortController()

    await expect(
      probeGitRemoteIdentity("/repos/team's quirky", 'ssh:builder', {
        signal: controller.signal,
        timeoutMs: 500
      })
    ).resolves.toEqual({
      status: 'homepages-only',
      repositoryHomepages: [
        { remoteName: 'origin', provider: 'gitlab', url: 'https://gitlab.example.com/team/quirky' }
      ]
    })
    expect(getConnection).toHaveBeenCalledWith('builder')
    expect(execCommand).toHaveBeenCalledWith(
      connection,
      `git -C '/repos/team'\\''s quirky' remote -v`,
      expect.objectContaining({ timeoutMs: 500, signal: controller.signal })
    )
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('keeps SSH out of identity detection during repo registration', async () => {
    const target = { id: 'builder', generation: 1 }
    getTarget.mockReturnValue(target)
    getConnection.mockReturnValue({ getState, getTarget: () => target })
    getState.mockReturnValue({ status: 'connected' })
    execCommand.mockResolvedValue(gitlabRemote)

    await expect(detectGitRemoteIdentity('/repos/quirky', 'ssh:builder')).resolves.toBeNull()
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('does not probe a fenced SSH source; the managed server refreshes its own catalog', async () => {
    const target = {
      id: 'builder',
      generation: 1,
      quirkydFence: { environmentId: 'managed-builder' }
    }
    getTarget.mockReturnValue(target)
    getConnection.mockReturnValue({ getState, getTarget: () => target })
    getState.mockReturnValue({ status: 'connected' })

    await expect(probeGitRemoteIdentity('/repos/quirky', 'ssh:builder')).resolves.toEqual({
      status: 'unavailable'
    })
    expect(execCommand).not.toHaveBeenCalled()
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('discards a remote result when the SSH registration was replaced during the read', async () => {
    const target = { id: 'builder', generation: 1 }
    getTarget.mockReturnValue(target)
    getConnection.mockReturnValue({ getState, getTarget: () => target })
    getState.mockReturnValue({ status: 'connected' })
    execCommand.mockImplementation(async () => {
      getTarget.mockReturnValue({ ...target, generation: 2 })
      return gitlabRemote
    })

    await expect(probeGitRemoteIdentity('/repos/quirky', 'ssh:builder')).resolves.toEqual({
      status: 'unavailable'
    })
  })

  // A runtime host's Git is executed by that environment's own server, and the SSH target on its
  // repo row lives in that server's namespace. Dialing a same-named target here answers for
  // another machine's repository.
  it('refuses a runtime host', async () => {
    await expect(probeGitRemoteIdentity('/repos/quirky', 'runtime:env-a')).resolves.toEqual({
      status: 'unavailable'
    })
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('reports unavailable when the local git command fails', async () => {
    vi.mocked(gitExecFileAsync).mockRejectedValue(new Error('not a git repository'))

    await expect(probeGitRemoteIdentity('/repos/quirky', 'local')).resolves.toEqual({
      status: 'unavailable'
    })
  })

  it('bounds the local probe with a deadline and forwards the caller signal', async () => {
    vi.mocked(gitExecFileAsync).mockResolvedValue({ stdout: gitlabRemote, stderr: '' })
    const controller = new AbortController()

    await probeGitRemoteIdentity('/repos/quirky', 'local', { signal: controller.signal })

    expect(gitExecFileAsync).toHaveBeenCalledWith(
      ['remote', '-v'],
      expect.objectContaining({
        cwd: '/repos/quirky',
        timeout: expect.any(Number),
        signal: controller.signal
      })
    )
    const [, options] = vi.mocked(gitExecFileAsync).mock.calls[0]
    expect(options.timeout).toBeGreaterThan(0)
  })

  it('maps a timed-out local probe to unavailable, never no-remote', async () => {
    vi.mocked(gitExecFileAsync).mockRejectedValue(new Error('git timed out.'))

    await expect(probeGitRemoteIdentity('/repos/quirky', 'local')).resolves.toEqual({
      status: 'unavailable'
    })
  })

  it('maps an aborted probe to unavailable, never no-remote', async () => {
    const abortError = new Error('The operation was aborted')
    abortError.name = 'AbortError'
    vi.mocked(gitExecFileAsync).mockRejectedValue(abortError)
    const controller = new AbortController()
    controller.abort()

    await expect(
      probeGitRemoteIdentity('/repos/quirky', 'local', { signal: controller.signal })
    ).resolves.toEqual({ status: 'unavailable' })
  })
})
