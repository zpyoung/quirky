import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session-account-home'
import { switchAccountHomeResolves } from '../../structured-agent-switch-account'

const PROFILE = '00000000-0000-4000-8000-000000000001'
const managedHome: AgentSessionAccountHome = {
  kind: 'opencode',
  locator: { kind: 'managed', managedProfileId: PROFILE }
}

const accountsOf =
  (...ids: string[]) =>
  () => ({ list: () => ({ accounts: ids.map((id) => ({ id })) }) })

let directory: string | undefined

afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
    directory = undefined
  }
})

describe('whether a segment’s own account still exists', () => {
  it('finds a single-directory account by its path', async () => {
    directory = await mkdtemp(join(tmpdir(), 'quirky-switch-home-'))

    expect(await switchAccountHomeResolves({ variable: 'CODEX_HOME', path: directory })).toBe(true)
    expect(
      await switchAccountHomeResolves({ variable: 'CODEX_HOME', path: join(directory, 'gone') })
    ).toBe(false)
  })

  it('finds a managed OpenCode profile that is still registered', async () => {
    expect(await switchAccountHomeResolves(managedHome, accountsOf('other', PROFILE))).toBe(true)
    expect(await switchAccountHomeResolves(managedHome, accountsOf(PROFILE.toUpperCase()))).toBe(
      true
    )
  })

  it('does not find a managed OpenCode profile that was deleted', async () => {
    expect(await switchAccountHomeResolves(managedHome, accountsOf('other'))).toBe(false)
    expect(await switchAccountHomeResolves(managedHome, accountsOf())).toBe(false)
  })

  it('treats accounts it cannot read as gone', async () => {
    expect(
      await switchAccountHomeResolves(managedHome, () => ({
        list: () => {
          throw new Error('accounts.json unreadable')
        }
      }))
    ).toBe(false)
  })

  it('always finds the user’s own OpenCode environment', async () => {
    expect(
      await switchAccountHomeResolves(
        { kind: 'opencode', locator: { kind: 'unmanaged' } },
        accountsOf()
      )
    ).toBe(true)
  })
})
