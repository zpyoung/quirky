declare module 'virtual:quirky-chat-host-modules' {
  /** Host modules an installed Chat release reads, keyed by canonical module id. */
  export const chatHostModules: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  /** Host modules a release loads on demand, keyed by canonical module id. */
  export const chatHostLazyModules: Readonly<
    Record<string, () => Promise<Readonly<Record<string, unknown>>>>
  >
}
