// Quirky's tools for Mercury supervisors, as a host offers them to its own Mercury chats.

/** The host serves Quirky's tools to the Mercury chats it runs, because the Avatar and Bot
 *  authorities, the proposal holds and the bridge all run in its own process. A host without it
 *  (`quirky serve`, quirkyd, or an older build) runs no Mercury chat with Quirky tools. */
export const MERCURY_TOOLS_CAPABILITY = 'mercury-tools.v1' as const
