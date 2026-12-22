import { describe, expect, it } from 'vitest'
import { startupAgentCreateFields, buildTaskWorkspaceCreateParams } from './workspace-create-params'

describe('startupAgentCreateFields', () => {
  it('sends startupAgent + createdWithAgent so the host resolves launch args', () => {
    expect(startupAgentCreateFields('claude')).toEqual({
      startupAgent: 'claude',
      createdWithAgent: 'claude'
    })
  })

  it('launches no agent when none was picked', () => {
    expect(startupAgentCreateFields(undefined)).toEqual({})
  })
})

type Args = Parameters<typeof buildTaskWorkspaceCreateParams>[0]

function githubItem(type: 'issue' | 'pr', number: number, title: string): Args['item'] {
  const path = type === 'pr' ? 'pull' : 'issues'
  const url = `https://github.com/acme/app/${path}/${number}`
  return { provider: 'github', source: { type, repoId: 'repo-1', number, title, url } }
}

function jiraItem(key: string, title: string): Args['item'] {
  const url = `https://acme.atlassian.net/browse/${key}`
  return { provider: 'jira', source: { key, title, url } }
}

const loginIssue = githubItem('issue', 88, 'Investigate login')

describe('task workspace create params', () => {
  it.each<{ title: string; args: Args; expected: object; absent?: string[] }>([
    {
      title: 'passes a GitHub PR URL as an agent draft and links the PR',
      args: {
        item: githubItem('pr', 123, 'Fix mobile tasks'),
        targetRepoId: 'ignored-for-github',
        setupDecision: 'run',
        agent: 'codex',
        workspaceName: '  mobile-tasks  ',
        hostedStartPoint: {
          baseBranch: 'origin/main',
          pushTarget: { remoteName: 'origin', branchName: 'feature/mobile-tasks' }
        }
      },
      expected: {
        repo: 'id:repo-1',
        name: 'mobile-tasks',
        displayName: 'Fix mobile tasks',
        displayNameKind: 'generated',
        setupDecision: 'run',
        activate: true,
        startupDraft: 'https://github.com/acme/app/pull/123',
        createdWithAgent: 'codex',
        linkedPR: 123,
        baseBranch: 'origin/main',
        pushTarget: { remoteName: 'origin', branchName: 'feature/mobile-tasks' }
      }
    },
    {
      title: 'omits startup draft and agent when blank terminal is selected',
      args: {
        item: loginIssue,
        targetRepoId: 'ignored-for-github',
        setupDecision: 'skip',
        agent: 'blank'
      },
      expected: {
        repo: 'id:repo-1',
        name: 'issue-88',
        displayName: 'Investigate login',
        displayNameKind: 'generated',
        setupDecision: 'skip',
        activate: true,
        linkedIssue: 88
      },
      absent: ['startupDraft', 'createdWithAgent']
    },
    {
      title: 'marks an edited task label as user-owned',
      args: {
        item: loginIssue,
        targetRepoId: 'ignored-for-github',
        setupDecision: 'skip',
        workspaceName: 'My workspace',
        nameIsAutoManaged: false
      },
      expected: { name: 'My workspace', displayName: 'My workspace', displayNameKind: 'user' }
    },
    {
      title: 'keeps the startup draft when no agent was provided so the host can auto-pick',
      args: {
        item: githubItem('issue', 89, 'Auto-pick agent'),
        targetRepoId: 'ignored-for-github',
        setupDecision: 'inherit'
      },
      expected: { startupDraft: 'https://github.com/acme/app/issues/89', linkedIssue: 89 },
      absent: ['createdWithAgent']
    },
    {
      title: 'links GitLab merge requests and carries explicit base branch overrides',
      args: {
        item: {
          provider: 'gitlab',
          source: {
            type: 'mr',
            repoId: 'repo-2',
            number: 7,
            title: 'Port drawer',
            url: 'https://gitlab.com/acme/app/-/merge_requests/7'
          }
        },
        targetRepoId: 'ignored-for-gitlab',
        setupDecision: 'inherit',
        agent: 'claude',
        baseBranch: 'origin/release',
        hostedStartPoint: { baseBranch: 'origin/main' },
        branchNameOverride: 'port-drawer',
        sparseCheckout: { directories: ['mobile'], presetId: 'preset-1' },
        note: '  keep mobile parity  '
      },
      expected: {
        repo: 'id:repo-2',
        name: 'mr-7',
        displayName: 'Port drawer',
        startupDraft: 'https://gitlab.com/acme/app/-/merge_requests/7',
        createdWithAgent: 'claude',
        linkedGitLabMR: 7,
        baseBranch: 'origin/release',
        branchNameOverride: 'port-drawer',
        sparseCheckout: { directories: ['mobile'], presetId: 'preset-1' },
        comment: 'keep mobile parity'
      }
    },
    {
      title: 'creates Linear workspaces in the selected repo and links the identifier',
      args: {
        item: {
          provider: 'linear',
          source: {
            identifier: 'ENG-42',
            title: 'Ship Linear parity',
            url: 'https://linear.app/acme/issue/ENG-42/ship-linear-parity'
          }
        },
        targetRepoId: 'repo-linear',
        setupDecision: 'inherit',
        agent: 'grok'
      },
      expected: {
        repo: 'id:repo-linear',
        name: 'eng-42',
        displayName: 'ENG-42 Ship Linear parity',
        linkedLinearIssue: 'ENG-42',
        startupDraft: 'https://linear.app/acme/issue/ENG-42/ship-linear-parity',
        createdWithAgent: 'grok'
      }
    },
    {
      title: 'links Jira through linkedWorkItem because worktree.create has no flat Jira field',
      args: {
        item: jiraItem('QUIRKY-123', 'Add Jira to mobile'),
        targetRepoId: 'repo-jira',
        setupDecision: 'inherit',
        agent: 'claude',
        note: 'mobile parity'
      },
      expected: {
        repo: 'id:repo-jira',
        name: 'quirky-123',
        displayName: 'QUIRKY-123 Add Jira to mobile',
        startupDraft: 'https://acme.atlassian.net/browse/QUIRKY-123',
        createdWithAgent: 'claude',
        comment: 'mobile parity',
        linkedWorkItem: {
          provider: 'jira',
          type: 'issue',
          number: 0,
          title: 'Add Jira to mobile',
          url: 'https://acme.atlassian.net/browse/QUIRKY-123',
          jiraIdentifier: 'QUIRKY-123'
        }
      },
      // A stray linkedLinearIssue would relink the workspace to the wrong provider.
      absent: ['linkedLinearIssue']
    },
    {
      title: 'keeps a user-edited workspace name over the derived Jira name',
      args: {
        item: jiraItem('QUIRKY-9', 'Rename me'),
        targetRepoId: 'repo-jira',
        setupDecision: 'inherit',
        workspaceName: 'my-branch',
        nameIsAutoManaged: false
      },
      expected: { name: 'my-branch' }
    }
  ])('$title', ({ args, expected, absent = [] }) => {
    const params = buildTaskWorkspaceCreateParams(args)
    expect(params).toMatchObject(expected)
    for (const key of absent) {
      expect(params).not.toHaveProperty(key)
    }
  })
})
