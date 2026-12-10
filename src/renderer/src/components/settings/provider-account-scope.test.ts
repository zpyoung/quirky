import { describe, expect, it } from 'vitest'
import { getExecutionHostLabel } from '../../../../shared/execution-host'
import {
  getProviderAccountScope,
  getProviderRateLimitScope,
  getRemoteAccountsPaneScope
} from './provider-account-scope'

const LOCAL_HOST_LABEL = getExecutionHostLabel('local')

describe('getProviderAccountScope', () => {
  it('describes provider accounts as client-owned for this computer', () => {
    expect(getProviderAccountScope({ kind: 'local' }, null)).toEqual({
      label: LOCAL_HOST_LABEL,
      description:
        'Credentials and account checks for this provider are owned by this desktop client. To use a server, change Settings > Remote Quirky Servers > New projects open on.'
    })
  })

  it('names the owning server instead of its environment id', () => {
    expect(
      getProviderAccountScope({ kind: 'environment', environmentId: 'env-1' }, ' build-box ')
    ).toEqual({
      label: 'Remote server: build-box',
      description:
        'Credentials and account checks for this provider are owned by this remote server. To use another host, change Settings > Remote Quirky Servers > New projects open on.'
    })
  })

  it('keeps the label bare when the server is not in the saved list', () => {
    const target = { kind: 'environment' as const, environmentId: 'env-1' }
    expect(getProviderAccountScope(target, null).label).toBe('Remote server')
    expect(getProviderRateLimitScope(target, '  ', 'GitHub').label).toBe('Remote server')
  })

  it('describes provider API budgets as host-scoped', () => {
    expect(getProviderRateLimitScope({ kind: 'local' }, null, 'GitHub')).toEqual({
      label: LOCAL_HOST_LABEL,
      description:
        'GitHub API budget is fetched from the CLI on this desktop client. Choose a server in the Host menu at the top of Settings to see its budget.'
    })
    expect(
      getProviderRateLimitScope(
        { kind: 'environment', environmentId: 'env-1' },
        'build-box',
        'GitLab'
      )
    ).toEqual({
      label: 'Remote server: build-box',
      description:
        'GitLab API budget is fetched from the CLI on this remote server. Choose another host in the Host menu at the top of Settings to see its budget.'
    })
  })
})

describe('getRemoteAccountsPaneScope', () => {
  const LOCAL_ACCOUNTS_KEPT =
    'Accounts managed on this desktop are unchanged. Choose this computer in the Host menu at the top of Settings to view them.'

  it('names the owning server once the saved-server list resolves', () => {
    expect(getRemoteAccountsPaneScope(' build-box ')).toEqual({
      label: 'Remote server: build-box',
      description: LOCAL_ACCOUNTS_KEPT
    })
  })

  it('keeps the label bare before the server name is known', () => {
    for (const unnamed of [null, '', '   ']) {
      expect(getRemoteAccountsPaneScope(unnamed)).toEqual({
        label: 'Remote server',
        description: LOCAL_ACCOUNTS_KEPT
      })
    }
  })
})
