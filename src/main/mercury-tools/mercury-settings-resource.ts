// Client settings as Mercury supervisors read and propose them: only the display preferences and
// default agent the Avatar's own settings.set already allows. Anything else, including every
// setting that can carry a secret, a command or a permission, is your owner's to change.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AvatarSettingsArgs } from '../../shared/avatar/avatar-housekeeping-verbs'
import { SettingsUpdate } from '../../shared/rpc-contract/client-settings-params'
import {
  MercuryToolRefusal,
  type MercuryApplyResult,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryResourceRead
} from './mercury-tool-contract'

export type MercurySettingsPort = {
  get(): Record<string, unknown>
  /** The runtime's own settings update, the path Settings saves through. */
  update(patch: Record<string, unknown>): Promise<unknown>
}

const ALLOWED: readonly string[] = Object.keys(AvatarSettingsArgs.shape)
/** Every other key a settings update accepts. */
const OWNER_ONLY: readonly string[] = Object.keys(SettingsUpdate.removeDefault().shape).filter(
  (key) => !ALLOWED.includes(key)
)

const SETTINGS_TARGET = { kind: 'settings', id: 'client' }

const updateArgs = AvatarSettingsArgs.extend({
  baseRevision: z.string().min(1).describe('The revision quirky_settings_get returned.')
})

/** The revision of the settings a supervisor may change; other settings moving never stales it. */
export function mercurySettingsRevision(settings: Record<string, unknown>): string {
  const allowed = Object.fromEntries(ALLOWED.map((key) => [key, settings[key] ?? null]))
  return `rev:${createHash('sha256').update(JSON.stringify(allowed)).digest('hex')}`
}

export function mercurySettingsRead(port: MercurySettingsPort): MercuryResourceRead {
  return {
    name: 'settings_get',
    description:
      'Read the settings you may propose changes to, with the revision a change must name.',
    roles: ['avatar'],
    args: z.object({}).strict(),
    read: () => {
      const settings = port.get()
      return {
        settings: Object.fromEntries(ALLOWED.map((key) => [key, settings[key] ?? null])),
        revision: mercurySettingsRevision(settings),
        ownerOnly: OWNER_ONLY
      }
    }
  }
}

export function mercurySettingsUpdate(port: MercurySettingsPort): MercuryProposalOperation {
  return {
    name: 'settings_update',
    description:
      'Propose a change to display preferences or the default agent. Settings that hold secrets, commands or permissions are changed only by your owner.',
    roles: ['avatar'],
    args: updateArgs,
    sensitiveFields: OWNER_ONLY,
    plan: (_caller, args) => {
      const settings = port.get()
      const revision = mercurySettingsRevision(settings)
      if (args.baseRevision !== revision) {
        throw new MercuryToolRefusal('stale_revision', 'Settings changed; read them again.', {
          revision
        })
      }
      return planChange(settings, changesOf(args))
    },
    replan: (_caller, _target, payload) => planChange(port.get(), changesOf(payload)),
    apply: async (_actor, target, baseRevision, payload): Promise<MercuryApplyResult> => {
      const parsed = AvatarSettingsArgs.safeParse(payload)
      if (target.kind !== SETTINGS_TARGET.kind || !parsed.success) {
        return { state: 'refused', reason: 'The proposed settings no longer validate.' }
      }
      const settings = port.get()
      const revision = mercurySettingsRevision(settings)
      const changes = changesOf(payload)
      if (revision !== baseRevision) {
        return { state: 'stale', revision, freshDiff: planChange(settings, changes).diff }
      }
      const rollback = Object.fromEntries(
        Object.keys(changes).map((key) => [key, settings[key] ?? null])
      )
      await port.update(changes)
      return { state: 'applied', revision: mercurySettingsRevision(port.get()), rollback }
    }
  }
}

function changesOf(source: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    ALLOWED.filter((key) => source[key] !== undefined).map((key) => [key, source[key]])
  )
}

function planChange(
  settings: Record<string, unknown>,
  changes: Record<string, unknown>
): MercuryProposalPlan {
  const payload: Record<string, unknown> = {}
  const diff: string[] = []
  for (const [key, value] of Object.entries(changes)) {
    const before = settings[key] ?? null
    if (JSON.stringify(before) !== JSON.stringify(value)) {
      payload[key] = value
      diff.push(`${key}: ${JSON.stringify(before)} -> ${JSON.stringify(value)}`)
    }
  }
  return {
    target: SETTINGS_TARGET,
    baseRevision: mercurySettingsRevision(settings),
    payload,
    summary: `change settings: ${Object.keys(payload).join(', ') || 'nothing'}`,
    affected: ['your client settings'],
    permissionChanges: [],
    diff
  }
}
