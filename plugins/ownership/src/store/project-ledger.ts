import type { z } from 'zod'
import { RecordSet, type OwnershipDb } from './ownership-db'
import {
  changeSchema,
  consultationSchema,
  mapSchema,
  noteSchema,
  ownerSessionSchema,
  personalCloseSchema,
  ruleSchema,
  settingsSchema,
  type AdoptedMap,
  type Change,
  type Consultation,
  type Settings
} from './ownership-records'

const SETTINGS = 'settings'

/** Everything stored for one project. Nothing here reads another project. */
export function projectLedger(db: OwnershipDb, projectKey: string) {
  const set = <Schema extends z.ZodType>(kind: string, schema: Schema) =>
    new RecordSet(db, projectKey, kind, schema)
  const settings = set('settings', settingsSchema)
  const maps = set('map', mapSchema)
  const changes = set('change', changeSchema)
  const consultations = set('consultation', consultationSchema)
  return {
    projectKey,
    transaction: <T>(work: () => T): T => db.transaction(work),
    maps,
    rules: set('rule', ruleSchema),
    notes: set('note', noteSchema),
    changes,
    consultations,
    ownerSessions: set('owner-session', ownerSessionSchema),
    /** The changes a person closed, not an agent or this plugin. */
    personalCloses: set('personal-close', personalCloseSchema),
    settings: (): Settings =>
      settings.get(SETTINGS) ?? {
        domains: [],
        automaticConsultation: false,
        consultationTurnedOn: null
      },
    saveSettings: (value: Settings) => settings.put(SETTINGS, value),
    adoptedMap: (memberKey: string): AdoptedMap | null => maps.get(`adopted:${memberKey}`),
    openChange: (workspaceId: string): Change | null =>
      changes.where('workspaceId', workspaceId).find(({ status }) => status === 'open') ?? null,
    /** Applies only while the record is still in the state the caller read before it waited. */
    moveConsultation(before: Consultation, patch: Partial<Consultation>): Consultation {
      const current = consultations.get(before.id)
      if (!current || current.state !== before.state) {
        return current ?? before
      }
      return consultations.put(before.id, { ...current, ...patch })
    },
    evidence: (memberKey: string, commit: string, paths: readonly string[]) =>
      db.evidence(projectKey, memberKey, commit, paths),
    latestBaseline: (memberKey: string) => db.latestBaseline(projectKey, memberKey),
    saveEvidence: (memberKey: string, commit: string, files: Record<string, string | null>) =>
      db.saveEvidence(projectKey, memberKey, commit, files)
  }
}

export type ProjectLedger = ReturnType<typeof projectLedger>
