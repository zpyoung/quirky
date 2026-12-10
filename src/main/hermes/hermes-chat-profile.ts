import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const IDENTITY_FILES = ['config.yaml', '.env', 'SOUL.md', 'profile.yaml', 'auth.json', 'state.db']

export function hermesProfileRoot(home: string): string {
  return basename(dirname(home)) === 'profiles' ? dirname(dirname(home)) : home
}

export function hermesArgumentsProfile(args: readonly string[]): string | null {
  for (const [index, token] of args.entries()) {
    if (token === '--') {
      break
    }
    const value =
      token === '-p' || token === '--profile'
        ? args[index + 1]
        : token.startsWith('--profile=')
          ? token.slice('--profile='.length)
          : undefined
    if (value !== undefined) {
      const name = value.trim().toLowerCase()
      return PROFILE.test(name) ? name : null
    }
  }
  return null
}

export async function liveHermesProfile(root: string, name: string): Promise<string | null> {
  if (name === 'default' || !PROFILE.test(name)) {
    return null
  }
  const home = join(root, 'profiles', name)
  const [actualRoot, actualHome, folder, deleted] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(home).catch(() => null),
    lstat(home).catch(() => null),
    lstat(join(dirname(home), '.deleted', name)).catch(() => null)
  ])
  if (
    !actualRoot ||
    actualHome !== join(actualRoot, 'profiles', name) ||
    !folder?.isDirectory() ||
    deleted
  ) {
    return null
  }
  for (const file of IDENTITY_FILES) {
    if ((await stat(join(home, file)).catch(() => null))?.isFile()) {
      return home
    }
  }
  return null
}

export async function hermesActiveHome(home: string): Promise<string> {
  if (hermesProfileRoot(home) !== home) {
    return home
  }
  const selection = await readFile(join(home, 'active_profile'), 'utf8').then(
    (value) => value.trim().toLowerCase(),
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  if (!selection || selection === 'default' || !/^\w[\w.-]*$/u.test(selection)) {
    return home
  }
  const sticky = join(home, 'profiles', selection)
  if (!(await stat(sticky).catch(() => null))?.isDirectory()) {
    return home
  }
  const live = await liveHermesProfile(home, selection)
  if (!live) {
    throw new Error('The active Hermes profile is not a live profile inside this Hermes home.')
  }
  return live
}

export async function assertHermesPinnedHome(home: string): Promise<void> {
  const root = hermesProfileRoot(home)
  if (
    root === home
      ? (await hermesActiveHome(home)) === home
      : await liveHermesProfile(root, basename(home))
  ) {
    return
  }
  throw new Error(
    'The Hermes profile pinned to this chat is no longer available. Restore that profile before opening this chat.'
  )
}

export async function hermesHistoryHomes(root: string): Promise<string[]> {
  const profiles = await readdir(join(root, 'profiles')).catch(() => [])
  const live = await Promise.all(profiles.map((name) => liveHermesProfile(root, name)))
  return [root, ...live.filter((home) => home !== null)]
}

export async function isHermesStateFile(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isFile() === true
}
