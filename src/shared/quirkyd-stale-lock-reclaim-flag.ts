/**
 * The quirkyd flag that reclaims a stale instance lock. A module of its own so the phone's web
 * routes can name it without pulling the reclaim command builder's shell quoting into their chunks.
 */
export const QUIRKYD_RECLAIM_STALE_LOCK_FLAG = '--reclaim-stale-lock'
