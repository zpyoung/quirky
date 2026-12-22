import { quoteStartupArg } from './tui-agent-startup-shell'

const FUNCTION_NAME = '__quirky_omp_draft'
export const OMP_DRAFT_LAUNCH_PREFIX = `eval 'builtin --query set' 2>/dev/null && eval 'function ${FUNCTION_NAME}; `

/** Clear the calling shell's prefill without replacing the agent's exit status. */
export function withOmpDraftCleanup(command: string): string {
  const fish = `function ${FUNCTION_NAME}; ${command}; set -l __quirky_status $status; set -e -g QUIRKY_OMP_PREFILL; return $__quirky_status; end`
  const posix = `${FUNCTION_NAME}() { ${command}; set -- "$?"; unset QUIRKY_OMP_PREFILL; return "$1"; }`
  // Fish supports builtin --query; other shells reject it without parsing the wrong definition.
  return `eval 'builtin --query set' 2>/dev/null && eval ${quoteStartupArg(fish)} || eval ${quoteStartupArg(posix)}; ${FUNCTION_NAME}`
}
