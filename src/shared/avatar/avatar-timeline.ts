import type { AvatarLogEntry } from './avatar-types'

export type AvatarDayRecap = {
  since: number | null
  actions: number
  passed: number
  settled: number
  refused: number
  youActed: number
}

export function avatarLogText(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

export function avatarLogTexts(entry: AvatarLogEntry, key: string): string[] {
  const value = entry.body[key]
  return Array.isArray(value)
    ? value.filter((text): text is string => typeof text === 'string')
    : []
}

export function isAvatarActionEntry(entry: AvatarLogEntry): boolean {
  if (entry.kind !== 'action') {
    return false
  }
  const verb = avatarLogText(entry, 'verb')
  return verb !== 'avatar_rule_add' && verb !== 'avatar_rule_remove'
}

export function localDayStart(at: number): number {
  const day = new Date(at)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

export function reopenedAvatarItemIds(log: readonly AvatarLogEntry[]): Set<string> {
  const ids = new Set<string>()
  for (const entry of log) {
    if (entry.kind === 'user-acted') {
      const id = avatarLogText(entry, 'reopenedItemId')
      if (id !== null) {
        ids.add(id)
      }
    }
  }
  return ids
}

/** Counts of the log entries after `since` (exclusive) up to `until` (inclusive). */
export function avatarDayRecap(
  log: readonly AvatarLogEntry[],
  since: number | null,
  until: number
): AvatarDayRecap {
  const recap: AvatarDayRecap = {
    since,
    actions: 0,
    passed: 0,
    settled: 0,
    refused: 0,
    youActed: 0
  }
  for (const entry of log) {
    if ((since !== null && entry.at <= since) || entry.at > until) {
      continue
    }
    if (isAvatarActionEntry(entry)) {
      recap.actions += 1
    } else if (entry.kind === 'passed') {
      recap.passed += avatarLogTexts(entry, 'itemIds').length
    } else if (entry.kind === 'settled-for-you') {
      recap.settled += 1
    } else if (entry.kind === 'refused') {
      recap.refused += 1
    } else if (entry.kind === 'user-acted') {
      recap.youActed += 1
    }
  }
  return recap
}
