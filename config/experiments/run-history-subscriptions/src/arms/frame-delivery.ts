export type FrameDelivery = {
  /** Something changed. Never sends inline, so a commit does not wait for its subscribers. */
  notify(): void
  /** Sends in flight or owed. */
  queued(): number
  close(): void
}

/** `send` delivers whatever is current and resolves once the observer acknowledged it. */
export type CreateDelivery = (send: () => Promise<void>) => FrameDelivery
