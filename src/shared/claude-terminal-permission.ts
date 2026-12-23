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
      [...text].every((character) => {
        const code = character.charCodeAt(0)
        return code === 9 || code === 10 || (code >= 32 && code !== 127)
      })
  )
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
): { selected: number; deny: number } | null {
  const lines = screen.tail.filter((line) => line.trim() !== '')
  const question = lines.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
  const heading = lines.findLastIndex((line) => line.trim() === 'Bash command')
  const footer = lines.at(-1)
  if (
    screen.draft?.trim() ||
    heading === -1 ||
    question === -1 ||
    heading >= question ||
    !footer ||
    !/tab to amend.*esc to cancel/i.test(footer) ||
    !claudePermissionDialogVisible(lines)
  ) {
    return null
  }
  // ink reflows commands and adds a gutter independently of terminal soft wraps
  const body = lines
    .slice(heading + 1, question)
    .join('\n')
    .replace(/^\s*│ ?/gm, '')
    .replace(/\s/g, '')
  const unwrapped = command.replace(/\s/g, '')
  if (!body.includes(unwrapped)) {
    return null
  }
  const rows = lines
    .slice(question + 1, -1)
    .map((line) => /^\s*(❯|›|>)?\s*(\d+)\.\s+(.+?)\s*$/.exec(line))
  if (rows.length < 2 || rows.some((row, index) => !row || Number(row[2]) !== index + 1)) {
    return null
  }
  const selected = rows.flatMap((row, index) => (row?.[1] ? [index] : []))
  const deny = rows.findIndex((row) => row?.[3] === 'No')
  if (rows[0]?.[3] !== 'Yes' || deny === -1 || deny !== rows.length - 1 || selected.length !== 1) {
    return null
  }
  return { selected: selected[0], deny }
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
