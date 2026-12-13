import { MERCURY_TOOLS_CAPABILITY } from '../../shared/mercury-tools'

let servesTools: () => boolean = () => false

/** Set by the tool host: whether this process holds what a Mercury tool call needs. */
export function bindMercuryToolsAvailability(available: () => boolean): void {
  servesTools = available
}

/** `mercury-tools.v1` where this host serves Quirky's tools to its Mercury chats; an older client
 *  ignores it. */
export function mercuryToolsCapabilities(): (typeof MERCURY_TOOLS_CAPABILITY)[] {
  return servesTools() ? [MERCURY_TOOLS_CAPABILITY] : []
}
