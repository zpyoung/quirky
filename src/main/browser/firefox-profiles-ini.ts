import { createHash } from 'node:crypto'
import { join, posix } from 'node:path'

export const MAX_PROFILES_INI_BYTES = 1024 * 1024

const CUSTOM_PROFILE_ID_RE = /^custom-[0-9a-f]{16}$/

export type FirefoxInstallLocation = {
  iniDir: string
  profilesRoot: string
  isPrimary: boolean
}

export type FirefoxIniProfile = {
  name: string
  // Resolved absolute profile folder; stays in main process.
  folder: string
  isDefault: boolean
}

type ProfileSectionDraft = {
  name?: string
  path?: string
  isRelative?: string
  isDefault: boolean
}

function resolveFirefoxProfilePath(
  rawPath: string,
  isRelative: boolean,
  iniDir: string
): string | null {
  if (!rawPath || rawPath.includes('\0') || rawPath.split('/').includes('..')) {
    return null
  }
  if (isRelative) {
    if (rawPath.startsWith('/')) {
      return null
    }
    const base = posix.resolve(iniDir)
    const resolved = posix.resolve(base, rawPath)
    const rel = posix.relative(base, resolved)
    if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel)) {
      return null
    }
    return resolved
  }
  if (!rawPath.startsWith('/')) {
    return null
  }
  const resolved = posix.resolve(rawPath)
  // Reject the filesystem root.
  if (posix.dirname(resolved) === resolved) {
    return null
  }
  return resolved
}

export function parseFirefoxProfilesIni(text: string, iniDir: string): FirefoxIniProfile[] {
  if (!text || text.includes('\0')) {
    return []
  }
  const normalized = text.startsWith('﻿') ? text.slice(1) : text
  const profileSections: ProfileSectionDraft[] = []
  let inSection = false
  let currentProfile: ProfileSectionDraft | null = null

  const flushDraft = (): void => {
    if (currentProfile && currentProfile.path && currentProfile.isRelative !== undefined) {
      profileSections.push(currentProfile)
    }
  }

  // Validate the complete document before returning entries so malformed files yield nothing.
  for (const rawLine of normalized.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith(';') || line.startsWith('#')) {
      continue
    }
    if (line.startsWith('[')) {
      if (!line.endsWith(']')) {
        return []
      }
      const sectionName = line.slice(1, -1).trim()
      if (sectionName.length === 0 || sectionName.includes('[') || sectionName.includes(']')) {
        return []
      }
      flushDraft()
      inSection = true
      currentProfile = /^Profile\d+$/i.test(sectionName) ? { isDefault: false } : null
      continue
    }
    if (!inSection) {
      return []
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      return []
    }
    const key = line.slice(0, eq).trim().toLowerCase()
    if (key.length === 0) {
      return []
    }
    if (currentProfile) {
      const value = line.slice(eq + 1).trim()
      if (key === 'path') {
        currentProfile.path = value
      } else if (key === 'isrelative') {
        currentProfile.isRelative = value
      } else if (key === 'name') {
        currentProfile.name = value
      } else if (key === 'default') {
        currentProfile.isDefault = value === '1'
      }
    }
  }
  flushDraft()

  const profiles: FirefoxIniProfile[] = []
  for (const section of profileSections) {
    if (!section.path || (section.isRelative !== '0' && section.isRelative !== '1')) {
      continue
    }
    const folder = resolveFirefoxProfilePath(section.path, section.isRelative === '1', iniDir)
    if (!folder) {
      continue
    }
    const name = section.name || posix.basename(folder) || folder
    profiles.push({ name, folder, isDefault: section.isDefault })
  }
  return profiles
}

export function firefoxProfileFolderKey(folder: string): string {
  return posix.resolve(folder)
}

export function isFirefoxCustomProfileId(id: string): boolean {
  return CUSTOM_PROFILE_ID_RE.test(id)
}

export function firefoxCustomProfileId(canonicalFolder: string): string {
  const digest = createHash('sha256').update(firefoxProfileFolderKey(canonicalFolder)).digest('hex')
  return `custom-${digest.slice(0, 16)}`
}

export function firefoxProfileSortRank(dirName: string): number {
  if (dirName.includes('default-release')) {
    return 0
  }
  if (dirName.includes('default')) {
    return 1
  }
  return 2
}

export function firefoxProfileDisplayName(dirName: string): string {
  return dirName.includes('.') ? dirName.split('.').slice(1).join('.') : dirName
}

export function errnoCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined
  }
  return undefined
}

export function firefoxInstallLocations(): FirefoxInstallLocation[] {
  const home = process.env.HOME ?? ''
  if (!home) {
    return []
  }
  const iniDir = join(home, 'Library', 'Application Support', 'Firefox')
  return [{ iniDir, profilesRoot: join(iniDir, 'Profiles'), isPrimary: true }]
}
