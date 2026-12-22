/**
 * The Codex hook command every Quirky build writes, frozen per form.
 *
 * Why frozen: ~/.codex is shared by every Quirky instance and build on this
 * HOME. Bytes that depend on the build make two builds rewrite each other's
 * entry, with a Codex trust session each time. A form changes only with a
 * bump here, and a build never rewrites an entry of a higher form.
 */
export const CODEX_HOOK_COMMAND_FORM = 1

const FORM_MARKER = /quirky-agent-hook-form=(\d+)/

// Why literals, not the shared hook constants: a change there must not move these bytes.
const POSIX_STDIN_DRAIN = '{ command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :'

function buildPosixCommand(): string {
  const rootScript = '"${QUIRKY_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh"'
  const sharedScript = '"${HOME-}/.quirky/agent-hooks/codex-hook.sh"'
  // Why the root branch: dormant until Quirky sets QUIRKY_AGENT_HOOK_ROOT, so the
  // bytes need not change when it does. The shared branch needs a hook port,
  // so a pane with hooks off and every shell outside Quirky only drain stdin.
  return [
    `: quirky-agent-hook-form=${CODEX_HOOK_COMMAND_FORM};`,
    `if [ -n "\${QUIRKY_PANE_KEY-}" ] && [ -n "\${QUIRKY_AGENT_HOOK_ROOT-}" ] && [ -f ${rootScript} ]; then /bin/sh ${rootScript} || :;`,
    `elif [ -z "\${QUIRKY_AGENT_HOOK_ROOT-}" ] && [ -n "\${QUIRKY_PANE_KEY-}" ] && [ -n "\${QUIRKY_AGENT_HOOK_PORT-}" ] && [ -f ${sharedScript} ]; then /bin/sh ${sharedScript} || :;`,
    `else ${POSIX_STDIN_DRAIN}; fi`
  ].join(' ')
}

export function buildCodexHookCommand(): string {
  return buildPosixCommand()
}

/**
 * The form of an Quirky-shaped Codex hook command. 0 is any form from before the
 * frozen command, including every retired one.
 */
export function readCodexHookCommandForm(command: string, currentCommand: string): number {
  if (command === currentCommand) {
    return CODEX_HOOK_COMMAND_FORM
  }
  const marker = FORM_MARKER.exec(command)
  return marker ? Number(marker[1]) : 0
}
