/**
 * Adds the Claude checks' behavior to the test extension. `probe` is `{ readConfig(), log(entry) }`.
 * Both hook sets always load, so each hook acts only when its own config key is set.
 * It must never read or log credentials or request headers.
 */
export function registerClaudeHooks(_pi, _probe) {}
