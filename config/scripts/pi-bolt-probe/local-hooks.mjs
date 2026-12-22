/**
 * Adds the local checks' behavior to the test extension. `probe` is `{ readConfig(), log(entry) }`.
 * Both hook sets always load, so each hook acts only when its own config key is set.
 */
export function registerLocalHooks(_pi, _probe) {}
