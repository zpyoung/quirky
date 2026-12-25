export const LOOPS_RUNTIME_CAPABILITY = 'loops.v1' as const
/** The host decides loops with `config.adaptive`; older hosts reject the key, so send it only here. */
export const LOOPS_ADAPTIVE_RUNTIME_CAPABILITY = 'loops.adaptive.v1' as const
/** The host knows `config.flowQueries`; older hosts reject the key, so send it only here. */
export const LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY = 'loops.flow-queries.v1' as const
