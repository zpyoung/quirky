import type { AvatarWorktreeRemovalCandidate } from './avatar-worktree-removal'

type KeptWorktree = { worktree: string; reason?: string }

const NAME_MAX = 80
const PATH_MAX = 160
const REASON_LINE_MAX = 200
const REASON_LINES_MAX = 8
const FILES_SHOWN = 3
const LINE_BREAKS = /\r\n|[\n\r\u0085\u2028\u2029]/
const UNPRINTABLE = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu
const MORE_FILES = /^(\d+) more local files or folders are not listed\.$/

type Flat = { text: string; changed: boolean }

function flatten(text: string, max: number, keep: 'start' | 'end' = 'start'): Flat {
  const flat = text.replace(UNPRINTABLE, ' ').trim()
  const cut =
    flat.length <= max
      ? flat
      : keep === 'start'
        ? `${flat.slice(0, max - 1)}…`
        : `…${flat.slice(flat.length - max + 1)}`
  return { text: cut, changed: cut !== text }
}

function sameNameKey(text: string): string {
  return text.replace(UNPRINTABLE, '').toLowerCase()
}

/** A kept reason as indented lines under its name, listing only the first few local files. */
function reasonLines(reason: string | undefined): string[] {
  const lines: string[] = []
  let shown = 0
  let hidden = 0
  const flushHidden = () => {
    if (hidden > 0) {
      lines.push(`  ${hidden} more local files or folders are not listed.`)
    }
    shown = 0
    hidden = 0
  }
  for (const raw of (reason ?? '').split(LINE_BREAKS)) {
    const more = MORE_FILES.exec(raw)
    if (more) {
      hidden += Number(more[1])
      continue
    }
    if (raw.startsWith('  ')) {
      if (shown < FILES_SHOWN) {
        shown += 1
        lines.push(`    ${flatten(raw, REASON_LINE_MAX).text}`)
      } else {
        hidden += 1
      }
      continue
    }
    flushHidden()
    const text = flatten(raw, REASON_LINE_MAX).text
    if (text) {
      lines.push(`  ${text}`)
    }
  }
  flushHidden()
  return lines.length > REASON_LINES_MAX ? [...lines.slice(0, REASON_LINES_MAX - 1), '  …'] : lines
}

/** Names the approved checkouts right after the host-checked safety, before any text an agent or host can shape; a name that doesn't plainly identify its checkout carries the path. */
export function avatarWorktreeBatchDisplay(
  hostId: string,
  candidates: readonly AvatarWorktreeRemovalCandidate[],
  removals: readonly AvatarWorktreeRemovalCandidate[],
  kept: readonly KeptWorktree[]
): string[] {
  const entries = candidates.map((candidate) => {
    const repo = flatten(candidate.repoName, NAME_MAX)
    const name = flatten(candidate.displayName || candidate.branch, NAME_MAX)
    const label = `${repo.text} / ${name.text}`
    return { candidate, repo, name, label, key: sameNameKey(label) }
  })
  const names = new Map(
    entries.map(({ candidate, repo, name, label, key }, index) => {
      const unclear =
        !name.text ||
        repo.changed ||
        name.changed ||
        sameNameKey(name.text) === sameNameKey(repo.text) ||
        entries.some((other, otherIndex) => otherIndex !== index && other.key === key)
      const path = flatten(candidate.path, PATH_MAX, 'end').text
      return [candidate.worktreeId, unclear ? `${label} (${path})` : label]
    })
  )
  const nameOf = (worktree: string) => names.get(worktree) ?? flatten(worktree, PATH_MAX).text
  return [
    'Checked as merged, with no unsaved or unique local files at risk.',
    'Each is checked again before removal. Changed or unsafe worktrees stay and are reported.',
    'Ignored build output and logs are deleted without being listed.',
    `Keeping ${kept.length} ${kept.length === 1 ? 'worktree' : 'worktrees'}${kept.length === 0 ? '.' : ' (nothing inside them will be deleted).'}`,
    `Host: ${hostId}`,
    '',
    'Remove only these worktrees:',
    ...removals.map((candidate) => `- ${nameOf(candidate.worktreeId)}`),
    ...(kept.length === 0
      ? []
      : [
          '',
          'Keeping these worktrees and why:',
          ...kept.map((row) => [`- ${nameOf(row.worktree)}`, ...reasonLines(row.reason)].join('\n'))
        ])
  ]
}
