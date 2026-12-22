import { basename, dirname } from 'node:path'

// Why enumerated: every Quirky build and instance writes the same current command,
// so "any Quirky-looking entry that is not mine" would strip a newer or older
// build's live entry. Only forms no build writes any more may be swept.
// #1019: `/bin/sh "<userData>/agent-hooks/codex-hook.sh"`.
const DOUBLE_QUOTED_SH = /^\/bin\/sh "([^"]+)"$/
// #1536 until hooks left ~/.codex (#2350): `if [ -x '<p>' ]; then /bin/sh '<p>'; fi`.
const EXEC_GUARDED_SH = /^if \[ -x ('(?:[^']|'\\'')*') \]; then \/bin\/sh \1; fi$/
// Real-home lane (#9501 until #10885): the file-guarded form draining with a
// bare `cat`. Never the `command -p cat` drain, which builds from before the
// frozen command still write and so must never be swept.
const BARE_CAT_FILE_GUARDED_SH =
  /^if \[ -f ('(?:[^']|'\\'')*') \] && \[ -r \1 \] && \[ -x \1 \]; then \/bin\/sh \1; else cat >\/dev\/null 2>&1 \|\| :; fi$/
function isAgentHooksScript(scriptPath: string): boolean {
  return (
    basename(scriptPath).toLowerCase() === 'codex-hook.sh' &&
    basename(dirname(scriptPath)) === 'agent-hooks'
  )
}

function unquotePosix(quoted: string): string {
  return quoted.slice(1, -1).replaceAll("'\\''", "'")
}

/** True only for a Codex hook command a retired Quirky build wrote into ~/.codex. */
export function isRetiredCodexHookCommand(command: string | undefined): boolean {
  if (!command) {
    return false
  }
  const doubleQuoted = DOUBLE_QUOTED_SH.exec(command)
  if (doubleQuoted) {
    return isAgentHooksScript(doubleQuoted[1]!)
  }
  const shGuarded = EXEC_GUARDED_SH.exec(command) ?? BARE_CAT_FILE_GUARDED_SH.exec(command)
  return shGuarded ? isAgentHooksScript(unquotePosix(shGuarded[1]!)) : false
}
