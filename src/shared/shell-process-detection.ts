// Why: shared between the runtime (dispatch guard, tui-idle fallback) and the
// renderer (agent-ready-wait, new-workspace). A bare shell is the negative
// signal for "is an agent running" because it garbles injected preambles.
const SHELL_NAMES = new Set(
  '|bash|zsh|sh|fish|pwsh|nu|ksh|mksh|dash|ash|tcsh|csh|elvish|xonsh'.split('|')
)

export function isShellProcess(processName: string): boolean {
  const normalized = processName
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase()
  const basename = normalized.split('/').pop() ?? normalized
  return SHELL_NAMES.has(normalized) || SHELL_NAMES.has(basename)
}

/** A shell name or the tab's neutral default title; blank is no evidence. */
export function titleShowsNoAgent(title: string, defaultTitle?: string): boolean {
  const trimmed = title.trim()
  return trimmed.length > 0 && (isShellProcess(trimmed) || trimmed === defaultTitle?.trim())
}
