// Encode only on folder changes; re-send each prompt so a child shell's report cannot stick.
export const BASH_CWD_REPORT_BLOCK = `__quirky_osc133_cwd_report() {
  if [[ "$PWD" != "\${__quirky_cwd_reported-}" ]]; then
    __quirky_cwd_reported=$PWD
    local LC_ALL=C __quirky_e= __quirky_c __quirky_i
    for (( __quirky_i = 0; __quirky_i < \${#PWD}; __quirky_i++ )); do
      __quirky_c=\${PWD:__quirky_i:1}
      case $__quirky_c in
        [A-Za-z0-9/._~-]) __quirky_e+=$__quirky_c ;;
        *) builtin printf -v __quirky_c '%d' "'$__quirky_c"; builtin printf -v __quirky_c '%%%02X' $(( __quirky_c & 255 )); __quirky_e+=$__quirky_c ;;
      esac
    done
    __quirky_cwd_encoded=$__quirky_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__quirky_cwd_encoded-}"
}`

export const ZSH_CWD_REPORT_BLOCK = `__quirky_cwd_report() {
  builtin emulate -L zsh
  builtin setopt no_multibyte
  if [[ $PWD != \${__quirky_cwd_reported-} ]]; then
    builtin typeset -g __quirky_cwd_reported=$PWD
    local __quirky_e= __quirky_c __quirky_i
    for (( __quirky_i = 1; __quirky_i <= $#PWD; __quirky_i++ )); do
      __quirky_c=$PWD[__quirky_i]
      case $__quirky_c in
        ([A-Za-z0-9/._~-]) __quirky_e+=$__quirky_c ;;
        (*) builtin printf -v __quirky_c '%d' "'$__quirky_c"; builtin printf -v __quirky_c '%%%02X' $(( __quirky_c & 255 )); __quirky_e+=$__quirky_c ;;
      esac
    done
    builtin typeset -g __quirky_cwd_encoded=$__quirky_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__quirky_cwd_encoded-}"
}`
