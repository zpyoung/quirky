import { readdirSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { homedir, platform } from 'node:os'
import path from 'node:path'
import { sortDirectoryEntriesByName } from './directory-entry-order'

const WARP_CHANNELS = [
  { macName: '.warp', linuxName: 'warp-terminal' },
  { macName: '.warp-preview', linuxName: 'warp-terminal-preview' },
  { macName: '.warp-oss', linuxName: 'warp-oss' },
  { macName: '.warp-dev', linuxName: 'warp-terminal-dev' },
  { macName: '.warp-local', linuxName: 'warp-terminal-local' },
  { macName: '.warp-integration', linuxName: 'warp-terminal-integration' }
]

function readDirectoryEntries(
  directoryPath: string,
  include: (entry: Dirent) => boolean
): Dirent[] {
  try {
    return sortDirectoryEntriesByName(
      readdirSync(directoryPath, { withFileTypes: true }).filter(include)
    )
  } catch {
    return []
  }
}

function addDedupeDirectory(
  directories: string[],
  seenDirectories: Set<string>,
  directoryPath: string
): void {
  const normalizedPath = path.posix.resolve(directoryPath)
  if (seenDirectories.has(normalizedPath)) {
    return
  }
  seenDirectories.add(normalizedPath)
  directories.push(directoryPath)
}

function warpThemeDirectoriesFromDataHomes(dataHomes: string[]): string[] {
  const directories: string[] = []
  const seenDirectories = new Set<string>()
  for (const dataHome of dataHomes) {
    addDedupeDirectory(directories, seenDirectories, path.posix.join(dataHome, 'themes'))
  }
  return directories
}

function getMacWarpThemeDirectories(home: string): string[] {
  return warpThemeDirectoriesFromDataHomes([
    ...WARP_CHANNELS.map((channel) => path.posix.join(home, channel.macName)),
    ...readDirectoryEntries(
      home,
      (entry) => entry.isDirectory() && entry.name.startsWith('.warp')
    ).map((entry) => path.posix.join(home, entry.name))
  ])
}

function getLinuxWarpThemeDirectories(home: string): string[] {
  const xdgDataHome = process.env.XDG_DATA_HOME
  // Why: XDG_DATA_HOME is only valid as an absolute path; relative values would
  // make discovery depend on Quirky's launch directory.
  const dataHome =
    xdgDataHome && path.posix.isAbsolute(xdgDataHome)
      ? xdgDataHome
      : path.posix.join(home, '.local', 'share')
  return warpThemeDirectoriesFromDataHomes([
    ...WARP_CHANNELS.map((channel) => path.posix.join(dataHome, channel.linuxName)),
    ...readDirectoryEntries(
      dataHome,
      (entry) =>
        entry.isDirectory() && (entry.name === 'warp-terminal' || entry.name.startsWith('warp-'))
    ).map((entry) => path.posix.join(dataHome, entry.name))
  ])
}

export function getWarpThemeDirectories(): string[] {
  const home = homedir()
  const plat = platform()

  switch (plat) {
    case 'darwin':
      return getMacWarpThemeDirectories(home)
    case 'linux':
      return getLinuxWarpThemeDirectories(home)
    default:
      return []
  }
}

export function warpThemeSourceLabelForDirectory(directoryPath: string): string {
  const parts = directoryPath.split(/\/+/).filter(Boolean)
  const themesIndex = parts.findLastIndex((part) => part.toLowerCase() === 'themes')
  if (themesIndex === -1) {
    return parts.at(-1) || 'Warp themes'
  }

  return parts[themesIndex - 1] || 'Warp themes'
}
