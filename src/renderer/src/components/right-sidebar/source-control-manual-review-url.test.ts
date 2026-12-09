import { describe, expect, it } from 'vitest'
import {
  buildSourceControlManualReviewUrl,
  resolveSourceControlManualReviewProvider
} from './source-control/review/manual-review-url'
import { parseRemoteRepo } from './source-control/review/remote-repo'

describe('resolveSourceControlManualReviewProvider', () => {
  it('prefers hosted review and creation providers over linked review hints', () => {
    expect(
      resolveSourceControlManualReviewProvider({
        hostedReviewProvider: 'gitlab',
        hostedReviewCreationProvider: 'github',
        linkedGitLabMR: 12
      })
    ).toBe('gitlab')
  })

  it('falls back through linked review metadata when no hosted provider is known', () => {
    expect(
      resolveSourceControlManualReviewProvider({
        linkedGitLabMR: 12
      })
    ).toBe('gitlab')
    expect(
      resolveSourceControlManualReviewProvider({
        linkedGitHubPR: 42
      })
    ).toBe('github')
    expect(
      resolveSourceControlManualReviewProvider({
        fallbackGitHubPRNumber: 42
      })
    ).toBe('github')
  })

  it('returns null when there is no provider hint', () => {
    expect(resolveSourceControlManualReviewProvider({})).toBeNull()
  })
})

describe('buildSourceControlManualReviewUrl', () => {
  it('builds a GitHub compare URL for the current remote branch', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'native-chat-does-not-auto-open',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@github.com:stablyai/orca.git',
        upstreamName: 'origin/native-chat-does-not-auto-open'
      })
    ).toBe(
      'https://github.com/stablyai/orca/compare/main...native-chat-does-not-auto-open?expand=1'
    )
  })

  it('qualifies GitHub fork heads when the push target remote differs from the base repo', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/upstream/main',
        branchName: 'feature/fork-head',
        repoRemoteName: 'upstream',
        repoRemoteUrl: 'https://github.com/stablyai/orca.git',
        pushTarget: {
          remoteName: 'fork',
          branchName: 'feature/fork-head',
          remoteUrl: 'git@github.com:contributor/quirky.git'
        }
      })
    ).toBe('https://github.com/stablyai/orca/compare/main...contributor:feature/fork-head?expand=1')
  })

  it('keeps slashes literal in a GitHub compare URL for a slash-containing branch name', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'slashdevcorpse/identifying-pwsh.exe-error',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@github.com:stablyai/orca.git',
        upstreamName: 'origin/slashdevcorpse/identifying-pwsh.exe-error'
      })
    ).toBe(
      'https://github.com/stablyai/orca/compare/main...slashdevcorpse/identifying-pwsh.exe-error?expand=1'
    )
  })

  it('builds a GitLab merge request URL for a self-hosted GitLab remote', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/release/next',
        branchName: 'feature/gitlab',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@gitlab.company.test:group/sub/quirky.git',
        provider: 'gitlab',
        upstreamName: 'origin/feature/gitlab'
      })
    ).toBe(
      'https://gitlab.company.test/group/sub/quirky/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2Fgitlab&merge_request%5Btarget_branch%5D=release%2Fnext'
    )
  })

  it('opens the GitLab New-MR page on the fork project when the branch was pushed to a fork', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/upstream/main',
        branchName: 'feature/fork-head',
        repoRemoteName: 'upstream',
        repoRemoteUrl: 'git@gitlab.company.test:group/sub/quirky.git',
        provider: 'gitlab',
        pushTarget: {
          remoteName: 'fork',
          branchName: 'feature/fork-head',
          remoteUrl: 'git@gitlab.company.test:contributor/quirky.git'
        }
      })
      // On the fork project — not group/sub/quirky, where source_branch would 404.
    ).toBe(
      'https://gitlab.company.test/contributor/quirky/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2Ffork-head&merge_request%5Btarget_branch%5D=main'
    )
  })

  it('suppresses the link when the branch tracks a fork remote with no resolvable push URL', () => {
    // Repro: branch pushed only to a fork (tracked via plain git, so pushTarget
    // is empty). A base-repo compare/main...quick-commands would 404 on origin.
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'quick-commands',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'https://github.com/stablyai/orca.git',
        upstreamName: 'pr-devajmeireles-quirky/quick-commands'
      })
    ).toBeNull()
  })

  it('uses the pushed upstream branch name when the local branch tracks a differently named branch on the base remote', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'local-wip-name',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@github.com:stablyai/orca.git',
        upstreamName: 'origin/feature/pushed-name'
      })
    ).toBe('https://github.com/stablyai/orca/compare/main...feature/pushed-name?expand=1')
  })

  it('still qualifies the fork head when Quirky resolved the fork push URL', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'quick-commands',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'https://github.com/stablyai/orca.git',
        upstreamName: 'pr-devajmeireles-quirky/quick-commands',
        pushTarget: {
          remoteName: 'pr-devajmeireles-quirky',
          branchName: 'quick-commands',
          remoteUrl: 'git@github.com:devajmeireles/quirky.git'
        }
      })
    ).toBe('https://github.com/stablyai/orca/compare/main...devajmeireles:quick-commands?expand=1')
  })

  it('does not guess a provider for unknown hosts without a provider hint', () => {
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'feature/unknown',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@git.company.test:team/quirky.git',
        upstreamName: 'origin/feature/unknown'
      })
    ).toBeNull()
  })

  it('suppresses the link when the branch was never pushed (no upstream, no push target)', () => {
    // Repro: local-only branch. main...<local-branch> lands on GitHub's
    // "There isn't anything to compare" page.
    expect(
      buildSourceControlManualReviewUrl({
        baseRef: 'refs/remotes/origin/main',
        branchName: 'codex-runtime-home-refactor-design',
        repoRemoteName: 'origin',
        repoRemoteUrl: 'git@github.com:stablyai/orca.git',
        upstreamName: null
      })
    ).toBeNull()
  })

  it.each([
    'ssh://git@altssh.gitlab.com:443/team/project.git',
    'git@altssh.gitlab.com:team/project.git',
    'ssh://git@ALTSSH.GITLAB.COM:443/team/project.git',
    'git@ALTSSH.GITLAB.COM:team/project.git'
  ])('canonicalizes GitLab SSH-over-443 web identity: %s', (remote) => {
    expect(parseRemoteRepo(remote)).toEqual({
      provider: 'gitlab',
      path: 'team/project',
      webBaseUrl: 'https://gitlab.com/team/project'
    })
  })

  it('does not infer GitLab or rewrite the web origin of an alias lookalike', () => {
    expect(parseRemoteRepo('ssh://git@altssh.gitlab.com.example.com:443/team/project.git')).toEqual(
      {
        provider: null,
        path: 'team/project',
        webBaseUrl: 'https://altssh.gitlab.com.example.com/team/project'
      }
    )
  })
})
