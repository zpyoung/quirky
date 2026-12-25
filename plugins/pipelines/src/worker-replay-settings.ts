import { z } from 'zod'
import {
  replaySettingsSchema,
  readReplaySettings,
  saveReplaySettings
} from './replay/replay-settings'
import type { OpenedPluginContext } from './worker-providers'

/** What the Settings tab shows: the choice, and how much is kept now. */
export function readReplayPanel(opened: OpenedPluginContext, projectKey: string) {
  return {
    ...readReplaySettings(opened.db, projectKey),
    kept: opened.runs.replay.artifacts.usage(projectKey)
  }
}

export function changeReplayContent(
  opened: OpenedPluginContext,
  projectKey: string,
  payload: Record<string, unknown>
) {
  const change = z
    .discriminatedUnion('change', [
      replaySettingsSchema.extend({ change: z.literal('settings') }),
      z.strictObject({ change: z.literal('delete') })
    ])
    .parse(payload)
  if (change.change === 'delete') {
    opened.runs.replay.artifacts.deleteContent(projectKey)
  } else {
    const { keepContent, retentionDays } = change
    saveReplaySettings(opened.db, projectKey, { keepContent, retentionDays }, Date.now())
    opened.runs.replay.artifacts.purgeExpired()
  }
  return readReplayPanel(opened, projectKey)
}
