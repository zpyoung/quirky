import { describe, expect, it } from 'vitest'
import type { NeedsYouHostState } from '@/store/slices/needs-you/needs-you-host-state'
import { ledgerWaitingFor } from './needs-you'

function ledgerHost(hostKey: 'local' | `runtime:${string}`, waiting: string[]): NeedsYouHostState {
  return {
    hostKey,
    environmentId: hostKey === 'local' ? null : hostKey.slice('runtime:'.length),
    label: hostKey,
    mode: 'ledger',
    items: [],
    waitingWorktreeIds: new Set(waiting)
  }
}

describe('ledgerWaitingFor', () => {
  it('reads a workspace on a host with a ledger from the ledger alone', () => {
    const needsYouHosts = { local: ledgerHost('local', ['repo::/a']) }

    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, { needsYouHosts })).toBe(true)
    expect(ledgerWaitingFor({ id: 'repo::/b', hostId: 'local' }, { needsYouHosts })).toBe(false)
    expect(ledgerWaitingFor({ id: 'repo::/a' }, { needsYouHosts })).toBe(true)
  })

  it('keeps twin workspaces on two hosts apart', () => {
    const needsYouHosts = {
      local: ledgerHost('local', []),
      'runtime:build-box': ledgerHost('runtime:build-box', ['repo::/a'])
    }

    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, { needsYouHosts })).toBe(false)
    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:build-box' }, { needsYouHosts })
    ).toBe(true)
  })

  it('leaves a workspace to its own signals when its host keeps no ledger', () => {
    const needsYouHosts: Record<string, NeedsYouHostState> = {
      'runtime:ovh-1': {
        hostKey: 'runtime:ovh-1',
        environmentId: 'ovh-1',
        label: 'ovh-1',
        mode: 'older-version',
        version: '2026.11',
        items: [],
        asksById: new Map()
      },
      'runtime:build-box': {
        hostKey: 'runtime:build-box',
        environmentId: 'build-box',
        label: 'build-box',
        mode: 'no-contact',
        lastContactAt: null
      }
    }

    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:ovh-1' }, { needsYouHosts })
    ).toBeNull()
    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:build-box' }, { needsYouHosts })
    ).toBeNull()
    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'ssh:devbox' }, { needsYouHosts })).toBeNull()
    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, {})).toBeNull()
  })
})
