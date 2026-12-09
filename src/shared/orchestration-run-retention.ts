/** Renderer-only, like the heartbeat settings, so an agent cannot decide how long the user's history lasts. */
export type OrchestrationRunRetentionSettings = {
  /** Delete settled orchestration Runs from the database once they go quiet; absent means on. */
  orchestrationRunRetentionEnabled?: boolean
}

export function isOrchestrationRunRetentionEnabled(
  settings: OrchestrationRunRetentionSettings | null | undefined
): boolean {
  return settings?.orchestrationRunRetentionEnabled !== false
}
