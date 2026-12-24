import { z } from 'zod'
import type { RuntimeTerminalRead } from './runtime-terminal-contracts'
import { AVATAR_ORIGINAL_TEXT_MAX } from './avatar/avatar-types'

const BASH_COMMAND = z
  .string()
  .min(1)
  .max(AVATAR_ORIGINAL_TEXT_MAX)
  .refine(
    (text) =>
      text.trim().length > 0 &&
      !/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text) &&
      [...text].every((character) => {
        const code = character.charCodeAt(0)
        return code === 9 || code === 10 || (code >= 32 && code !== 127)
      })
  )
const COMMAND_RULE = /^\s*[╌─-]+\s*$/
const VARIABLE_WARNING = "A variable in this command can't be checked before it runs"

const BASH_APPROVAL = z.object({
  approval: z.object({ tool: z.literal('Bash'), command: BASH_COMMAND })
})

export const CLAUDE_PERMISSION_OPTIONS = [
  { id: 'allow', label: 'Yes' },
  { id: 'deny', label: 'No' }
]

/** Keeps a complete, displayable command; a clipped preview cannot authorize execution. */
export function claudeBashApprovalCommand(value: unknown): string | null {
  const parsed = BASH_COMMAND.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** Reads complete Bash approvals from newer hooks; older envelopes remain terminal-only. */
export function parseClaudeBashApproval(prompt: string | undefined): string | null {
  try {
    const parsed = BASH_APPROVAL.safeParse(JSON.parse(prompt ?? ''))
    return parsed.success ? parsed.data.approval.command : null
  } catch {
    return null
  }
}

/** Locates the selected row and the one-time Yes/No choices in the live, matching Bash dialog. */
export function claudeBashApprovalSelection(
  screen: Pick<RuntimeTerminalRead, 'tail' | 'draft'>,
  command: string
): { selected: number; deny: number; labels: string[]; warning: boolean } | null {
  const lines = screen.tail.filter((line) => line.trim() !== '')
  const question = lines.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
  const heading = lines.findLastIndex((line) => line.trim() === 'Bash command')
  const footer = lines.findLastIndex((line) =>
    /^\s*(?:tab to amend|ctrl\+x r to report\b)/i.test(line)
  )
  if (
    screen.draft?.trim() ||
    heading === -1 ||
    question === -1 ||
    heading >= question ||
    footer === -1 ||
    footer <= question ||
    !/^(?:tab to amend|ctrl\+x r to report unwanted prompt).*esc to cancel$/i.test(
      lines.slice(footer).join(' ').replace(/\s+/g, ' ').trim()
    )
  ) {
    return null
  }
  const bodyLines = lines
    .slice(heading + 1, question)
    .join('\n')
    .split('\n')
  const gutter = bodyLines.findIndex((line) => /^\s*│/.test(line))
  const commandLines: string[] = []
  let hasWarning = false
  if (gutter !== -1) {
    let index = gutter
    while (index < bodyLines.length && /^\s*│/.test(bodyLines[index])) {
      commandLines.push(bodyLines[index].replace(/^\s*│ ?/, ''))
      index += 1
    }
    let warning = false
    let separated = false
    let timeoutNotice = false
    let variableWarning = ''
    for (const line of bodyLines.slice(index)) {
      if (COMMAND_RULE.test(line)) {
        separated = true
        warning = false
      } else if (
        separated &&
        /^\s*│\s*(?:Dangerous rm operation on possibly-empty variable path:|Claude Code\b)/.test(
          line
        )
      ) {
        warning = true
        hasWarning = true
      } else if (/^\s*│/.test(line)) {
        if (!warning) {
          return null
        }
      } else {
        warning = false
        if (/^\s*(?:⚠\s*)?Claude Code will automatically block this request\b/.test(line)) {
          timeoutNotice = true
        }
        if (!timeoutNotice && line.trim() !== '') {
          const candidate = [variableWarning, line.trim()].filter(Boolean).join(' ')
          if (!separated || !VARIABLE_WARNING.startsWith(candidate)) {
            return null
          }
          variableWarning = candidate
        }
      }
    }
    if (variableWarning !== '') {
      if (variableWarning !== VARIABLE_WARNING) {
        return null
      }
      hasWarning = true
    }
  } else {
    const notice = bodyLines.findIndex((line) =>
      /^\s*(?:⚠\s*)?Claude Code will automatically block this request\b/.test(line)
    )
    let block = bodyLines.slice(0, notice === -1 ? undefined : notice)
    const rules = block.flatMap((line, index) => (COMMAND_RULE.test(line) ? [index] : []))
    const [opening, closing] = rules
    if (
      rules.length === 2 &&
      opening <= 1 &&
      closing === opening + 2 &&
      closing === block.length - 1 &&
      block[opening + 1].trimStart() === command.trim()
    ) {
      // short commands have no gutter; do not extend this exception to ambiguous multiline blocks
      block = block.slice(opening + 1, closing)
    }
    const indent = /^[ \t]*/.exec(block[0] ?? '')?.[0] ?? ''
    for (const line of block) {
      if (!line.startsWith(indent)) {
        return null
      }
      commandLines.push(line.slice(indent.length))
    }
  }
  let remaining = command.trim()
  for (const chunk of commandLines) {
    if (chunk.trim() === '') {
      const blankBreak = /^[ \t]*\n/.exec(remaining)?.[0]
      if (!blankBreak || !remaining.slice(blankBreak.length).startsWith(`${chunk}\n`)) {
        return null
      }
      remaining = remaining.slice(blankBreak.length + chunk.length)
      continue
    }
    if (!remaining.startsWith(chunk)) {
      // hard newlines and blank lines disappear at paint boundaries; argument spacing does not
      const hardBreak = /^[ \t]*\n(?:[ \t]*\n)*/.exec(remaining)?.[0]
      const separator = hardBreak ?? (remaining.startsWith(` ${chunk}`) ? ' ' : '')
      if (!separator || !remaining.slice(separator.length).startsWith(chunk)) {
        return null
      }
      remaining = remaining.slice(separator.length)
    }
    remaining = remaining.slice(chunk.length)
  }
  if (remaining !== '') {
    return null
  }
  const rows: { label: string; selected: boolean }[] = []
  for (const line of lines.slice(question + 1, footer)) {
    const row = /^\s*(❯|›|>)?\s*(\d+)\.\s+(.+?)\s*$/.exec(line)
    if (row) {
      if (Number(row[2]) !== rows.length + 1) {
        return null
      }
      rows.push({ label: row[3], selected: Boolean(row[1]) })
    } else {
      const previous = rows.at(-1)
      if (!previous || !previous.label.startsWith('Yes,') || !/^\s+[^\s❯›>\d]/.test(line)) {
        return null
      }
      previous.label += ` ${line.trim()}`
    }
  }
  const selected = rows.flatMap((row, index) => (row.selected ? [index] : []))
  const deny = rows.findIndex((row) => row.label === 'No')
  if (
    rows.length < 2 ||
    rows.length > 4 ||
    rows[0]?.label !== 'Yes' ||
    deny === -1 ||
    deny !== rows.length - 1 ||
    selected.length !== 1
  ) {
    return null
  }
  return { selected: selected[0], deny, labels: rows.map((row) => row.label), warning: hasWarning }
}

/** Reads Claude's own warning between the command and its question, whatever Claude says there. */
export function claudeBashPermissionWarning(screen: readonly string[]): string | null {
  const question = screen.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
  if (question === -1) {
    return null
  }
  const heading = screen.slice(0, question).findLastIndex((line) => line.trim() === 'Bash command')
  if (heading === -1 && !claudeBashCommandClipped(screen)) {
    return null
  }
  const body = screen.slice(heading + 1, question)
  const rules = body.flatMap((line, index) => (COMMAND_RULE.test(line) ? [index] : []))
  const gutter = body.findLastIndex((line) => /^\s*│/.test(line))
  // with the heading visible, a lone rule opens the command rather than closing it
  const closing = heading === -1 || rules.length >= 2 ? rules.at(-1) : undefined
  const start = closing ?? (gutter === -1 ? undefined : gutter)
  if (start === undefined) {
    return null
  }
  const notice = body
    .slice(start + 1)
    .map((line) => line.replace(/^\s*│ ?/, '').trim())
    .filter(Boolean)
  return notice.length === 0 ? null : notice.join(' ')
}

/** Whether Claude scrolled part of the command out of its dialog, so no screen shows all of it. */
export function claudeBashCommandClipped(screen: readonly string[]): boolean {
  const question = screen.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
  return (
    question !== -1 &&
    screen.slice(question + 1).some((line) => /^\s*↑\s*\d+ more lines?\s*$/.test(line))
  )
}

/** Whether Claude's live screen shows the Yes/No tool-permission dialog, not a plan or question. */
export function claudePermissionDialogVisible(screen: readonly string[]): boolean {
  const lines = screen.filter((line) => line.trim()).slice(-14)
  return (
    lines.some((line) => /^\s*(?:[❯›>]\s*)?1\. Yes\s*$/.test(line)) &&
    lines.some((line) => /^\s*(?:[❯›>]\s*)?[234]\. No\s*$/.test(line)) &&
    lines.some((line) =>
      /esc to cancel|enter to select|automatically block this request/i.test(line)
    )
  )
}

/**
 * Whether Claude's screen shows this command declined: its `$` line, the interrupt right under it,
 * then only the empty prompt. An older interrupt further up never counts, because more follows it.
 */
export function claudePermissionDeclined(screen: readonly string[], command: string): boolean {
  if (claudePermissionDialogVisible(screen)) {
    return false
  }
  const lines = screen.filter((line) => line.trim() !== '')
  const interrupt = lines.findLastIndex((line) =>
    /^\s*⎿\s+Interrupted · What should Claude do instead\?\s*$/.test(line)
  )
  const promptBox = lines.slice(interrupt + 1)
  if (
    interrupt === -1 ||
    promptBox.length < 3 ||
    promptBox.length > 5 ||
    !/^\s*─+\s*$/.test(promptBox[0]) ||
    !/^\s*❯\s*$/.test(promptBox[1]) ||
    !/^\s*─+\s*$/.test(promptBox[2])
  ) {
    return false
  }
  const start = lines.slice(0, interrupt).findLastIndex((line) => /^\s*⎿\s+\$ /.test(line))
  const continuation = lines.slice(start + 1, interrupt)
  if (start === -1 || continuation.some((line) => !/^\s+[^\s⎿⏺❯]/.test(line))) {
    return false
  }
  const shown = [lines[start].replace(/^\s*⎿\s+\$ /, ''), ...continuation]
    .join('')
    .replace(/\s+/g, '')
  // claude may wrap a long command mid-word, so only the characters are compared
  const full = command.replace(/\s+/g, '')
  return shown.endsWith('…')
    ? shown.length > 1 && full.startsWith(shown.slice(0, -1))
    : shown === full
}

/** Positive execution evidence below a dismissed permission dialog; a blank repaint proves nothing. */
export function claudePermissionWorkResumed(screen: readonly string[]): boolean {
  if (claudePermissionDialogVisible(screen)) {
    return false
  }
  const lines = screen
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-12)
  return (
    lines.some((line) => /^[✢✳✶✻✽*·]\s+.+(?:…|\.{3})\s+\(\d/.test(line)) &&
    lines.some((line) => /\(ctrl\+b to run in background\)|esc to interrupt/i.test(line))
  )
}
