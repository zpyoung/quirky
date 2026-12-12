import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as OsModule from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn(() => '/home/testuser') }))

vi.mock('os', async () => ({
  ...(await vi.importActual<typeof OsModule>('os')),
  homedir: homedirMock
}))

const tempDirs: string[] = []

afterEach(() => {
  vi.resetModules()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHome(config: string | null): void {
  const home = mkdtempSync(join(tmpdir(), 'quirky-ssh-alias-claim-'))
  tempDirs.push(home)
  homedirMock.mockReturnValue(home)
  if (config !== null) {
    mkdirSync(join(home, '.ssh'), { recursive: true })
    writeFileSync(join(home, '.ssh', 'config'), config)
  }
}

async function aliasClaims() {
  return import('./ssh-config-alias-claim')
}

describe('user ssh_config alias claims', () => {
  it('answers uncertain until a read completes, then from that read', async () => {
    makeHome('Host *\n  ForwardAgent yes\n')
    const claims = await aliasClaims()

    expect(claims.mayUserSshConfigClaimAlias('prod')).toBe(true)
    await claims.loadUserSshConfigAliasClaims()
    expect(claims.mayUserSshConfigClaimAlias('prod')).toBe(false)
  })

  it('reads a Host block that names the alias as a claim', async () => {
    makeHome('Host *\n  ForwardAgent yes\nHost prod\n  HostName prod.internal\n')
    const claims = await aliasClaims()

    await expect(claims.mayUserSshConfigClaimAliasAfterRead('prod')).resolves.toBe(true)
    await expect(claims.mayUserSshConfigClaimAliasAfterRead('stage')).resolves.toBe(false)
  })

  it('follows an Include through the asynchronous expansion', async () => {
    makeHome('Include extra.conf\nHost *\n  ForwardAgent yes\n')
    writeFileSync(join(homedirMock(), '.ssh', 'extra.conf'), 'Host prod\n  User ops\n')
    const claims = await aliasClaims()

    await expect(claims.mayUserSshConfigClaimAliasAfterRead('prod')).resolves.toBe(true)
  })

  it('reads a missing config as uncertainty, not absence', async () => {
    makeHome(null)
    const claims = await aliasClaims()

    await expect(claims.loadUserSshConfigAliasClaims()).resolves.toBeNull()
    await expect(claims.mayUserSshConfigClaimAliasAfterRead('prod')).resolves.toBe(true)
  })

  it('shares one read between concurrent callers', async () => {
    makeHome('Host *\n  ForwardAgent yes\n')
    const claims = await aliasClaims()

    const first = claims.loadUserSshConfigAliasClaims()
    const second = claims.loadUserSshConfigAliasClaims()
    expect(second).toBe(first)
    await first
  })
})
