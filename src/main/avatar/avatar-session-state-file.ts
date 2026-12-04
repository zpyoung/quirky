import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { avatarSessionStateSchema } from '../../shared/avatar/avatar-schema'
import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import { parseStoredJson } from './avatar-database'

const AVATAR_SESSION_STATE_FILE = join('fork-avatar', 'avatar-session.json')

/** Where `AvatarRuntime` keeps its one `AvatarSessionState` between runs. */
export type AvatarSessionStatePort = {
  load(): AvatarSessionState | null
  save(state: AvatarSessionState): void
}

/**
 * The session state as a JSON file next to `avatar.db`, written whole through a rename so a crash
 * leaves the previous state. A missing or unreadable file loads as null, so the avatar starts fresh.
 */
export function createAvatarSessionStateFile(
  profileDirectory: () => string
): AvatarSessionStatePort {
  const path = (): string => join(profileDirectory(), AVATAR_SESSION_STATE_FILE)
  return {
    load: () => {
      let text: string
      try {
        text = readFileSync(path(), 'utf8')
      } catch {
        return null
      }
      const parsed = avatarSessionStateSchema.safeParse(parseStoredJson(text))
      return parsed.success ? parsed.data : null
    },
    save: (state) => {
      const target = path()
      mkdirSync(dirname(target), { recursive: true })
      const temporary = `${target}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
      renameSync(temporary, target)
    }
  }
}
