import { quotePosixShell } from './shell-argument-quoting'

export type PosixCommandPathLookupTarget =
  | { kind: 'literal'; value: string }
  | { kind: 'shell-variable'; name: string }

const SHELL_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export function buildPosixCommandPathLookupScript(target: PosixCommandPathLookupTarget): string {
  const commandAssignment = buildCommandAssignment(target)
  // Shell command resolution can be masked by aliases, functions, and builtins, so inspect PATH.
  return [
    `_quirky_lookup_command=${commandAssignment}`,
    'resolved=',
    'case "$_quirky_lookup_command" in',
    '  */*)',
    '    case "$_quirky_lookup_command" in',
    '      /*) _quirky_lookup_candidate=$_quirky_lookup_command ;;',
    '      *) _quirky_lookup_candidate=${PWD%/}/$_quirky_lookup_command ;;',
    '    esac',
    '    if [ -x "$_quirky_lookup_candidate" ] && [ ! -d "$_quirky_lookup_candidate" ]; then',
    '      resolved=$_quirky_lookup_candidate',
    '    fi',
    '    ;;',
    '  *)',
    '    _quirky_lookup_remaining=${PATH-}',
    '    while :; do',
    '      case "$_quirky_lookup_remaining" in',
    '        *:*)',
    '          _quirky_lookup_component=${_quirky_lookup_remaining%%:*}',
    '          _quirky_lookup_remaining=${_quirky_lookup_remaining#*:}',
    '          _quirky_lookup_has_more=1',
    '          ;;',
    '        *)',
    '          _quirky_lookup_component=$_quirky_lookup_remaining',
    '          _quirky_lookup_has_more=',
    '          ;;',
    '      esac',
    '      [ -n "$_quirky_lookup_component" ] || _quirky_lookup_component=.',
    '      case "$_quirky_lookup_component" in',
    '        /*) _quirky_lookup_candidate=$_quirky_lookup_component/$_quirky_lookup_command ;;',
    '        *) _quirky_lookup_candidate=${PWD%/}/$_quirky_lookup_component/$_quirky_lookup_command ;;',
    '      esac',
    '      if [ -x "$_quirky_lookup_candidate" ] && [ ! -d "$_quirky_lookup_candidate" ]; then',
    '        resolved=$_quirky_lookup_candidate',
    '        break',
    '      fi',
    '      [ -n "$_quirky_lookup_has_more" ] || break',
    '    done',
    '    ;;',
    'esac'
  ].join('\n')
}

function buildCommandAssignment(target: PosixCommandPathLookupTarget): string {
  if (target.kind === 'literal') {
    return quotePosixShell(target.value)
  }
  if (!SHELL_VARIABLE_NAME_PATTERN.test(target.name)) {
    throw new Error(`Invalid shell variable name: ${target.name}`)
  }
  return `\${${target.name}-}`
}
