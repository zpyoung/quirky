// Login profiles can rebuild PATH; re-add Quirky's CLI first and Quirky's own agent copies last.
export const QUIRKY_CLI_POSIX_PATH_RESTORE = `if [ -n "\${QUIRKY_CLI_BIN_DIR:-}" ]; then
  case "\${PATH:-}" in
    "$QUIRKY_CLI_BIN_DIR"|"$QUIRKY_CLI_BIN_DIR":*) ;;
    *) export PATH="$QUIRKY_CLI_BIN_DIR\${PATH:+:$PATH}" ;;
  esac
fi
if [ -n "\${QUIRKY_MANAGED_AGENT_PATH:-}" ]; then
  case ":\${PATH:-}:" in
    *":$QUIRKY_MANAGED_AGENT_PATH:"*) ;;
    *) export PATH="\${PATH:+$PATH:}$QUIRKY_MANAGED_AGENT_PATH" ;;
  esac
fi`
