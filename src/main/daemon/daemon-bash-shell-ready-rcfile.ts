import { getPosixOmpShellWrapper } from '../pty/omp-shell-wrapper'
import { QUIRKY_CLI_POSIX_PATH_RESTORE } from '../../shared/quirky-cli-shell-path'
import { MANAGED_DATA_ACCOUNT_POSIX_RESTORE } from '../../shared/managed-data-account-shell'
import { getPosixCodexShellLaunchPreflight } from '../../shared/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../shared/claude-shell-function'
import { BASH_PROMPT_COMMAND_COMPOSITION_BLOCK } from '../bash-prompt-command-composition'
import { BASH_CWD_REPORT_BLOCK } from '../shell-cwd-report'
import { BASH_FEATURE_CHANNEL_BLOCK, SHELL_STARTUP_IDENTITY_MARKER_BLOCK } from '../shell-templates'

export function getDaemonBashShellReadyRcfileContent(): string {
  return `# Quirky daemon bash shell-ready wrapper
${BASH_FEATURE_CHANNEL_BLOCK}
${SHELL_STARTUP_IDENTITY_MARKER_BLOCK}
# Why a plain variable: the channel is consumed and destroyed in these first
# lines, so nothing this shell later spawns can see or inherit the selection.
__quirky_ready_marker=""
__quirky_has_feature ready && __quirky_ready_marker=1
unset _quirky_shell_features
unset -f __quirky_has_feature
# A system bashrc may already run ble.sh; it never exports this state, so exported copies are inherited.
for __quirky_ble_var in _ble_attached _ble_decode_bind_state; do
  [[ -n "\${!__quirky_ble_var+set}" ]] || continue
  case "$(declare -p "$__quirky_ble_var" 2>/dev/null)" in "declare -x"*) unset "$__quirky_ble_var" ;; esac
done
unset __quirky_ble_var
[[ -f /etc/profile ]] && source /etc/profile
if [[ -f "$HOME/.bash_profile" ]]; then
  source "$HOME/.bash_profile"
elif [[ -f "$HOME/.bash_login" ]]; then
  source "$HOME/.bash_login"
elif [[ -f "$HOME/.profile" ]]; then
  source "$HOME/.profile"
fi
# Why: enable bracketed paste so Quirky can deliver a multiline startup prompt as
# a single literal paste (ESC[200~…ESC[201~); without it, older readline builds
# treat each embedded newline as Enter and mangle the prompt into PS2
# continuation. Modern readline defaults this on; force it for the rest.
[[ $- == *i* ]] && bind 'set enable-bracketed-paste on' 2>/dev/null
__quirky_restore_agent_teams_path() {
  [[ -n "\${QUIRKY_AGENT_TEAMS_SHIM_DIR:-}" ]] || return 0
  case "$PATH" in
    "\${QUIRKY_AGENT_TEAMS_SHIM_DIR}"|"\${QUIRKY_AGENT_TEAMS_SHIM_DIR}:"*) return 0 ;;
  esac
  export PATH="\${QUIRKY_AGENT_TEAMS_SHIM_DIR}:$PATH"
}
__quirky_restore_agent_teams_path
${QUIRKY_CLI_POSIX_PATH_RESTORE}
# Why: user startup files may set the default OpenCode config after Quirky's
# spawn env; restore the Quirky-managed config dir before the first prompt.
[[ -n "\${QUIRKY_OPENCODE_CONFIG_DIR:-}" ]] && export OPENCODE_CONFIG_DIR="\${QUIRKY_OPENCODE_CONFIG_DIR}"
${MANAGED_DATA_ACCOUNT_POSIX_RESTORE}
[[ -n "\${QUIRKY_MIMOCODE_CONFIG_DIR:-}" ]] && export MIMOCODE_CONFIG_DIR="\${QUIRKY_MIMOCODE_CONFIG_DIR}"
${getPosixOmpShellWrapper()}
# Why: Codex must keep using Quirky's runtime CODEX_HOME after profile scripts.
[[ -n "\${QUIRKY_CODEX_HOME:-}" ]] && export CODEX_HOME="\${QUIRKY_CODEX_HOME}"
${getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction()}
${BASH_CWD_REPORT_BLOCK}
# Why: emit OSC 133 C/D so terminal-command-lifecycle can drop stale agent
# status when the foreground command exits — mirrors the zsh daemon wrapper.
# Without this, bash users (default on most Linux distros) keep a stuck
# 'working' spinner after the CLI exits without a Stop/SessionEnd hook.
__quirky_initializing_wrapper=1
__quirky_osc133_precmd() {
  local exit_code=$?
  __quirky_in_prompt_command=1
  __quirky_osc133_cwd_report
  if [[ -n "\${__quirky_in_command:-}" ]]; then
    printf "\\033]133;D;%s\\007" "$exit_code"
    unset __quirky_in_command
  fi
  printf "\\033]133;A\\007"
  return "$exit_code"
}
__quirky_osc133_preexec() {
  if [[ -n "\${__quirky_prompt_status_capture_command:-}" && "$BASH_COMMAND" == "$__quirky_prompt_status_capture_command" ]]; then
    unset __quirky_initial_prompt
    __quirky_in_legacy_prompt_wrapper=1
    return 0
  fi
  if [[ -n "\${__quirky_initializing_wrapper:-}\${__quirky_in_debug_capture:-}\${__quirky_initial_prompt:-}\${__quirky_in_prompt_dispatch:-}\${__quirky_in_legacy_prompt_wrapper:-}\${__quirky_in_prompt_command:-}" ]]; then
    [[ -z "\${__quirky_initializing_wrapper:-}\${__quirky_in_debug_capture:-}" ]] || return 0
    if [[ -n "\${__quirky_initial_prompt:-}" && "$BASH_COMMAND" == "__quirky_osc133_precmd" ]]; then
      unset __quirky_initial_prompt; return 0
    fi
    if [[ -n "\${__quirky_in_prompt_dispatch:-}" ]]; then
      [[ -n "\${__quirky_dispatching_user_prompt_command:-}" ]] || return 0
      if [[ "\${FUNCNAME[1]:-}" == "__quirky_run_prompt_command_array" ]]; then
        case "$BASH_COMMAND" in
          '(( __quirky_exit_code == 0 ))'|'__quirky_restore_prompt_status "$__quirky_exit_code"'|'eval "$__quirky_prompt_part"'|'eval "$__quirky_final_prompt_command"'|__quirky_dispatching_user_prompt_command=*|__quirky_osc133_precmd|__quirky_osc133_epilogue) return 0 ;;
        esac
      fi
    elif [[ "\${FUNCNAME[1]:-}" == "__quirky_run_prompt_command_array" || "$BASH_COMMAND" == "__quirky_run_prompt_command_array" ]]; then
      return 0
    fi
    [[ -z "\${__quirky_in_legacy_prompt_wrapper:-}" || -n "\${__quirky_dispatching_user_prompt_command:-}" ]] || return 0
    if [[ -n "\${__quirky_in_prompt_command:-}" && "$BASH_COMMAND" == "__quirky_in_debug_capture=1" ]]; then
      return 0
    fi
  fi
  case "\${FUNCNAME[1]:-}" in
    __quirky_osc133_*|__quirky_restore_prompt_status|__bp_*) return 0 ;;
  esac
  case "$BASH_COMMAND" in
    __quirky_osc133_precmd|__quirky_osc133_epilogue) return 0 ;;
    # The prefix is only special while bash-preexec prompt hooks run.
    __bp_*) [[ -n "\${__quirky_in_prompt_command:-}" ]] && return 0 ;;
  esac
  __quirky_run_user_debug_trap
  # Why: a framework (bash-preexec/starship) may replace our DEBUG trap at the
  # first prompt; __quirky_osc133_epilogue re-takes it each prompt and stores the
  # framework's trap here, so the framework's own preexec still runs while our
  # command-start C survives its re-arm.
  if [[ -n "\${__quirky_chained_debug_trap:-}" ]]; then
    eval "$__quirky_chained_debug_trap" || true
  fi
  [[ -z "\${__quirky_in_prompt_command:-}" ]] || return 0
  # Why: a chained trap can invoke us more than once for a single command, so
  # emit C only on the first fire (the __quirky_in_command gate), and never for a
  # prompt-time hook — ours or bash-preexec's __bp_* helpers.
  [[ -z "\${__quirky_in_command:-}" ]] || return 0
  # functrace subshells (e.g. PS0 $(...)) inherit this trap but cannot set __quirky_in_command here.
  (( BASH_SUBSHELL == 0 )) || return 0
  # functrace runs this trap inside systemd's PS0 subshell, where a C would repeat the real command's
  case "$BASH_COMMAND" in __systemd_osc_context_*) return 0 ;; esac
  case "\${FUNCNAME[1]:-}" in __systemd_osc_context_*) return 0 ;; esac
  printf "\\033]133;C\\007"
  __quirky_in_command=1
}
# Why: adopt the latest user trap before Quirky retakes lifecycle ownership.
__quirky_osc133_epilogue() {
  # functrace runs DEBUG inside the adoption helpers; keep the prompt flag set so they cannot emit C.
  __quirky_adopt_outer_debug_trap
  unset __quirky_in_prompt_command
  trap '__quirky_osc133_preexec' DEBUG
  # Readline renders PS1 after entering raw mode; prompt hooks still run in cooked mode.
  if [[ -n "$__quirky_ready_marker" ]]; then
    # Attached ble.sh (0.3+) discards Bash's own prompt output and owns the TTY, so print directly.
    if [[ -n "\${_ble_attached-}" ]]; then
      # Its first render runs this before the key decoder attaches; wait for a later prompt.
      if [[ "\${_ble_decode_bind_state:-none}" != none ]]; then
        printf "\\033]777;quirky-shell-ready\\007"
        __quirky_ready_marker=""
      fi
    else
      PS1="\${PS1-}"'\\[\\e]777;quirky-shell-ready\\a\\]'
      __quirky_ready_marker=""
    fi
  fi
}
${BASH_PROMPT_COMMAND_COMPOSITION_BLOCK}
__quirky_prepend_prompt_command "__quirky_osc133_precmd"
__quirky_append_prompt_command '__quirky_in_debug_capture=1; __quirky_prompt_had_functrace=""; if [[ -o functrace ]]; then __quirky_prompt_had_functrace=1; set +T; fi; __quirky_outer_debug_trap_spec="$(trap -p DEBUG)"; [[ -z "$__quirky_prompt_had_functrace" ]] || set -T; unset __quirky_prompt_had_functrace __quirky_in_debug_capture'
__quirky_append_prompt_command "__quirky_osc133_epilogue"
__quirky_had_functrace=""
[[ -o functrace ]] && __quirky_had_functrace=1
set +T
__quirky_debug_trap_spec="$(trap -p DEBUG)"
[[ -z "$__quirky_had_functrace" ]] || set -T
if [[ -n "$__quirky_debug_trap_spec" && "$__quirky_debug_trap_spec" != "trap -- '__quirky_osc133_preexec' DEBUG" ]]; then
  __quirky_debug_trap_command="\${__quirky_debug_trap_spec#trap -- }"
  __quirky_debug_trap_command="\${__quirky_debug_trap_command% DEBUG}"
  eval "__quirky_user_debug_trap=$__quirky_debug_trap_command"
fi
unset __quirky_debug_trap_spec __quirky_debug_trap_command __quirky_had_functrace
unset -f __quirky_normalize_prompt_command_part __quirky_normalize_prompt_command __quirky_prepend_prompt_command __quirky_append_prompt_command
unset __quirky_prompt_command_normalized
# Why: arm DEBUG after wrapper setup; otherwise bash treats our own rcfile
# commands as a foreground command and emits a fake C/D before the first prompt.
__quirky_initial_prompt=1
trap '__quirky_osc133_preexec' DEBUG
unset __quirky_initializing_wrapper
`
}
