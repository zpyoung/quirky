import { BOTS_CAPABILITY } from '../../shared/bots/bot-capability'

let hostsBots = false

/** Startup marks this host as the one that runs bots. */
export function setHostsBots(hosts: boolean): void {
  hostsBots = hosts
}

/** `bots.v1` on the host that runs bots, so clients show the Bots section; nothing elsewhere. */
export function botsCapabilities(): (typeof BOTS_CAPABILITY)[] {
  return hostsBots ? [BOTS_CAPABILITY] : []
}
