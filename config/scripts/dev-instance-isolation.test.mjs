import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  dropInheritedDevInstanceEnv,
  pickInstancePort,
  resolveDevProfile
} from './dev-instance-isolation.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function checkout(kind) {
  const root = mkdtempSync(path.join(tmpdir(), 'quirky-dev-isolation-'))
  roots.push(root)
  if (kind === 'linked') {
    writeFileSync(path.join(root, '.git'), 'gitdir: /repo/.git/worktrees/feature\n')
  } else {
    mkdirSync(path.join(root, '.git'))
  }
  return root
}

const env = { HOME: '/Users/dev' }
const appSupport = '/Users/dev/Library/Application Support'

describe('resolveDevProfile', () => {
  it('isolates linked worktrees from each other and keeps quirky-dev for the main checkout', () => {
    const first = resolveDevProfile({ repoRoot: checkout('linked'), env })
    const second = resolveDevProfile({ repoRoot: checkout('linked'), env })
    const main = resolveDevProfile({ repoRoot: checkout('main'), env })

    expect(first.kind).toBe('worktree')
    expect(path.dirname(first.userDataPath)).toBe(path.join(appSupport, 'quirky-dev-wt'))
    expect(first.userDataPath).not.toBe(second.userDataPath)
    expect(main).toEqual({
      kind: 'shared',
      userDataPath: path.join(appSupport, 'quirky-dev')
    })
  })

  it('lets the flag, QUIRKY_DEV_PROFILE, and an explicit path override the default', () => {
    const repoRoot = checkout('linked')
    expect(resolveDevProfile({ repoRoot, mode: 'shared', env }).kind).toBe('shared')
    expect(
      resolveDevProfile({
        repoRoot: checkout('main'),
        env: { ...env, QUIRKY_DEV_PROFILE: 'worktree' }
      }).kind
    ).toBe('worktree')
    expect(
      resolveDevProfile({
        repoRoot,
        mode: 'shared',
        env: { ...env, QUIRKY_DEV_USER_DATA_PATH: '/tmp/custom' }
      })
    ).toEqual({ kind: 'custom', userDataPath: path.resolve('/tmp/custom') })
    expect(() =>
      resolveDevProfile({ repoRoot, env: { ...env, QUIRKY_DEV_PROFILE: 'other' } })
    ).toThrow('QUIRKY_DEV_PROFILE')
  })
})

describe('dropInheritedDevInstanceEnv', () => {
  it('drops a parent dev instance identity but keeps an explicit profile override', () => {
    const inherited = {
      QUIRKY_DEV_REPO_ROOT: '/worktrees/parent',
      QUIRKY_DEV_INSTANCE_KEY: '/worktrees/parent',
      QUIRKY_DEV_RENDERER_PORT: '15300',
      QUIRKY_USER_DATA_PATH: '/profiles/parent',
      QUIRKY_DEV_USER_DATA_PATH: '/profiles/parent'
    }
    dropInheritedDevInstanceEnv(inherited, '/worktrees/child')
    expect(inherited).toEqual({ QUIRKY_USER_DATA_PATH: '/profiles/parent' })

    const explicit = { ...inherited, QUIRKY_DEV_USER_DATA_PATH: '/profiles/mine' }
    dropInheritedDevInstanceEnv(explicit, '/worktrees/child')
    expect(explicit.QUIRKY_DEV_USER_DATA_PATH).toBe('/profiles/mine')

    const same = { ...inherited }
    dropInheritedDevInstanceEnv(same, '/worktrees/parent')
    expect(same).toEqual(inherited)
  })
})

describe('pickInstancePort', () => {
  it('is stable per key and sweeps forward past taken ports', async () => {
    const range = { base: 15200, spread: 200 }
    const first = await pickInstancePort('worktree-a', range, async () => true)
    expect(await pickInstancePort('worktree-a', range, async () => true)).toBe(first)
    expect(first).toBeGreaterThanOrEqual(15200)
    expect(first).toBeLessThan(15400)
    expect(await pickInstancePort('worktree-a', range, async (port) => port > first + 1)).toBe(
      first + 2
    )
    expect(await pickInstancePort('worktree-a', range, async () => false)).toBeNull()
  })
})
