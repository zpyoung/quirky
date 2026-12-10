import { z } from 'zod'
import { DEFAULT_BROWSER_USER_AGENT_MODE } from '../../shared/browser-user-agent-mode'
import type { RuntimeBrowserIdentity } from '../runtime/runtime-browser-commands-factory'

const Mode = z.enum(['clean', 'native'])
const Snapshot = z.union([
  z.object({
    state: z.enum(['missing', 'valid']),
    appliedMode: Mode,
    configuredMode: Mode,
    explicitSelection: z.boolean(),
    migrationNoticePending: z.boolean(),
    restartRequired: z.boolean()
  }),
  z.object({
    state: z.enum(['corrupt', 'future', 'unreadable']),
    appliedMode: z.literal(DEFAULT_BROWSER_USER_AGENT_MODE),
    configuredMode: z.null(),
    explicitSelection: z.null(),
    migrationNoticePending: z.null(),
    restartRequired: z.literal(false)
  })
])
const Status = z.object({
  identity: Snapshot,
  migrationNotice: z.object({ degraded: z.boolean() }).nullable()
})
const SetResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), identity: Snapshot }),
  z.object({
    ok: z.literal(false),
    identity: Snapshot,
    error: z.object({
      code: z.enum([
        'browser_identity_reset_required',
        'browser_identity_write_failed',
        'browser_identity_backup_failed'
      ]),
      message: z.string()
    })
  })
])

export function electronSidecarIdentity(
  request: (method: string, params: unknown) => Promise<unknown>
): RuntimeBrowserIdentity {
  return {
    get: async () => Status.parse(await request('browser.identity.get', undefined)),
    set: async (mode, { reset }) =>
      SetResult.parse(await request('browser.identity.set', { mode, reset }))
  }
}
