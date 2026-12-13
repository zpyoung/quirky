// The Mercury owner's memory-notes-v1 and skill-transfer-v1 replies, read strictly. Anything a
// reply carries beyond the fields named here is dropped, and a reply missing one is refused, so a
// transcript, a credential or a grant can never ride along into Quirky or out to a client.

import {
  MERCURY_NOTE_ORIGIN_VALUES,
  MERCURY_NOTE_TARGET_VALUES,
  MERCURY_SKILL_REVIEW_ORIGIN_VALUES,
  MERCURY_SKILL_REVIEW_STATUS_VALUES,
  type MercuryForgetResult,
  type MercuryLearningFeature,
  type MercuryMemoryNote,
  type MercuryNoteExport,
  type MercuryNoteScope,
  type MercurySkillFileChange,
  type MercurySkillHistory,
  type MercurySkillReview,
  type MercurySkillReviewSummary
} from '../../shared/mercury-learning'
import type { MercuryOwnerOffers } from '../mercury/mercury-native-connection'
import { isRecord } from '../mercury/mercury-owner-control'

export const MERCURY_MEMORY_NOTES_CONTRACT = 'memory-notes-v1'
export const MERCURY_SKILL_TRANSFER_CONTRACT = 'skill-transfer-v1'

/** Each feature the owner serves: the contract it needs, the methods, and the managed-build
 *  capability whose refusal leaves it out. */
const FEATURE_WIRE: Record<
  MercuryLearningFeature,
  { contract: string | null; methods: readonly string[]; refusedAs?: string }
> = {
  notes: {
    contract: MERCURY_MEMORY_NOTES_CONTRACT,
    methods: [
      'memory.notes.list',
      'memory.notes.add',
      'memory.notes.correct',
      'memory.notes.forget',
      'memory.notes.export',
      'projects.list',
      'config.get',
      'config.set'
    ]
  },
  'note-writes': { contract: MERCURY_MEMORY_NOTES_CONTRACT, methods: ['config.get', 'config.set'] },
  embedding: { contract: null, methods: ['memory.providers'], refusedAs: 'reliquary_memory' },
  'background-processing': { contract: null, methods: [], refusedAs: 'reliquary_memory' },
  'skill-review': {
    contract: null,
    methods: [
      'skill.review.list',
      'skill.review.get',
      'skill.review.approve',
      'skill.review.reject'
    ]
  },
  'skill-drafts': { contract: MERCURY_SKILL_TRANSFER_CONTRACT, methods: ['skill.review.list'] },
  'skill-use': { contract: MERCURY_SKILL_TRANSFER_CONTRACT, methods: [] },
  'slash-learn': { contract: null, methods: ['slash.exec'], refusedAs: 'unmetered_skill_drafting' },
  'skill-history': { contract: null, methods: ['skill.learning.graph', 'skill.rollback'] },
  'skill-transfer': {
    contract: MERCURY_SKILL_TRANSFER_CONTRACT,
    methods: ['skill.export', 'skill.import', 'skill.learning.graph']
  }
}

/** Whether the owner offers everything `feature` needs and its build doesn't refuse it. */
export function mercuryOffers(
  offers: MercuryOwnerOffers,
  feature: MercuryLearningFeature
): boolean {
  const wire = FEATURE_WIRE[feature]
  return (
    (wire.contract === null || offers.capabilities.has(wire.contract)) &&
    wire.methods.every((method) => offers.methods.has(method)) &&
    !mercuryBuildRefuses(offers, feature)
  )
}

/** Whether the owner's managed build refuses what `feature` needs, rather than lacking it. */
export function mercuryBuildRefuses(
  offers: MercuryOwnerOffers,
  feature: MercuryLearningFeature
): boolean {
  const refusedAs = FEATURE_WIRE[feature].refusedAs
  return refusedAs !== undefined && offers.refused.has(refusedAs)
}

export function readNoteScope(value: Record<string, unknown>, method: string): MercuryNoteScope {
  if (!Array.isArray(value.entries)) {
    throw new MercuryWireError(method)
  }
  return {
    target: wireEnum(value.target, MERCURY_NOTE_TARGET_VALUES, method),
    projectId: absent(value.project_id) ? null : text(value.project_id, method, 256),
    revision: integer(value.revision, method),
    entries: value.entries.map((entry) => readNote(entry, method))
  }
}

export function readNoteWrite(
  value: Record<string, unknown>,
  method: string
): { entry: MercuryMemoryNote; revision: number } {
  return { entry: readNote(value.entry, method), revision: integer(value.revision, method) }
}

export function readForgotten(value: Record<string, unknown>): MercuryForgetResult {
  const method = 'memory.notes.forget'
  if (value.forgotten !== true) {
    throw new MercuryWireError(method)
  }
  return {
    revision: integer(value.revision, method),
    backupsRemoved: integer(value.backups_removed, method),
    retained: strings(value.retained, method)
  }
}

export function readNoteExport(value: Record<string, unknown>): MercuryNoteExport {
  const method = 'memory.notes.export'
  if (value.format !== 'mercury-notes-v1' || !Array.isArray(value.scopes)) {
    throw new MercuryWireError(method)
  }
  return {
    format: 'mercury-notes-v1',
    scopes: value.scopes.map((scope) => {
      if (!isRecord(scope)) {
        throw new MercuryWireError(method)
      }
      return readNoteScope(scope, method)
    })
  }
}

export function readProjects(value: Record<string, unknown>): { id: string; name: string }[] {
  if (!Array.isArray(value.projects)) {
    throw new MercuryWireError('projects.list')
  }
  return value.projects.map((project) => {
    if (!isRecord(project)) {
      throw new MercuryWireError('projects.list')
    }
    const id = text(project.id, 'projects.list', 256)
    const name = typeof project.name === 'string' && project.name ? project.name.slice(0, 128) : id
    return { id, name }
  })
}

function readNote(value: unknown, method: string): MercuryMemoryNote {
  if (!isRecord(value)) {
    throw new MercuryWireError(method)
  }
  return {
    id: text(value.id, method, 80),
    text: text(value.text, method, 65_536),
    origin: wireEnum(value.origin, MERCURY_NOTE_ORIGIN_VALUES, method),
    sessionId: absent(value.session_id) ? null : text(value.session_id, method),
    recordedAt: optionalInteger(value.recorded_ms, method)
  }
}

export function readReviewSummary(value: unknown, method: string): MercurySkillReviewSummary {
  if (!isRecord(value)) {
    throw new MercuryWireError(method)
  }
  return {
    id: text(value.id, method, 256),
    revision: text(value.revision, method, 256),
    status: wireEnum(value.status, MERCURY_SKILL_REVIEW_STATUS_VALUES, method),
    skills: strings(value.skills, method),
    stale: value.stale === true,
    origin:
      MERCURY_SKILL_REVIEW_ORIGIN_VALUES.find((origin) => origin === value.origin) ?? 'unknown',
    sessionId: typeof value.session_id === 'string' ? value.session_id.slice(0, 256) : null
  }
}

export function readReviewList(value: Record<string, unknown>): MercurySkillReviewSummary[] {
  if (!Array.isArray(value.reviews)) {
    throw new MercuryWireError('skill.review.list')
  }
  return value.reviews.map((entry) => readReviewSummary(entry, 'skill.review.list'))
}

/** A review as Quirky shows it before you decide: every file before and after, which files aren't
 *  plain text, and what SKILL.md asks to use. */
export function readReview(value: Record<string, unknown>): Omit<MercurySkillReview, 'sharedFrom'> {
  const method = 'skill.review.get'
  if (!Array.isArray(value.changes)) {
    throw new MercuryWireError(method)
  }
  const changes = value.changes.map((entry) => {
    if (!isRecord(entry) || !Array.isArray(entry.changed_files)) {
      throw new MercuryWireError(method)
    }
    const files: MercurySkillFileChange[] = entry.changed_files.map((file) => {
      if (!isRecord(file)) {
        throw new MercuryWireError(method)
      }
      const path = text(file.path, method, 256)
      const after = absent(file.after) ? null : text(file.after, method, 262_144)
      return {
        path,
        before: absent(file.before) ? null : text(file.before, method, 262_144),
        after,
        executable: after !== null && skillFileExecutable(path, after)
      }
    })
    const skillMd = files.find((file) => file.path === 'SKILL.md')?.after ?? null
    return {
      name: text(entry.name, method, 64),
      baseRevision: optionalInteger(entry.base_revision, method),
      currentRevision: optionalInteger(entry.current_revision, method),
      archived: entry.archived === true,
      beforeArchived: typeof entry.before_archived === 'boolean' ? entry.before_archived : null,
      files,
      requestedTools: skillMd === null ? [] : requestedTools(skillMd)
    }
  })
  return { ...readReviewSummary(value, method), changes }
}

export function readHistory(value: Record<string, unknown>, name: string): MercurySkillHistory {
  const method = 'skill.learning.graph'
  const skill = Array.isArray(value.skills)
    ? value.skills.find(
        (entry: unknown) => isRecord(entry) && entry.source === 'managed' && entry.name === name
      )
    : undefined
  if (!isRecord(skill) || !Array.isArray(skill.revisions)) {
    throw new MercuryWireError(method)
  }
  return {
    name,
    current: revisionNumber(skill.revision, method),
    origin: label(skill.origin),
    revisions: skill.revisions.map((entry: unknown) => {
      if (!isRecord(entry)) {
        throw new MercuryWireError(method)
      }
      return {
        revision: revisionNumber(entry.revision, method),
        precedingRevision: absent(entry.preceding_revision)
          ? null
          : revisionNumber(entry.preceding_revision, method),
        action: label(entry.action),
        origin: label(entry.origin),
        changedAt: optionalInteger(entry.changed_ms, method),
        reviewId: typeof entry.review_id === 'string' ? entry.review_id.slice(0, 256) : null
      }
    })
  }
}

/** A skill revision's number; the learning graph reports it as a decimal string. */
function revisionNumber(value: unknown, method: string): number {
  const parsed = typeof value === 'string' && /^[0-9]{1,15}$/.test(value) ? Number(value) : value
  return integer(parsed, method)
}

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'md',
  'markdown',
  'txt',
  'json',
  'yaml',
  'yml',
  'toml',
  'csv',
  'tsv'
])
const GRANT_KEYS: ReadonlySet<string> = new Set([
  'allowed-tools',
  'allowed_tools',
  'tools',
  'permissions'
])

/** The owner's own rule: anything but listed text, a `#!` line or a NUL byte is executable. */
export function skillFileExecutable(path: string, content: string): boolean {
  const dot = path.lastIndexOf('.')
  const extension = dot > path.lastIndexOf('/') ? path.slice(dot + 1).toLowerCase() : ''
  return !TEXT_EXTENSIONS.has(extension) || content.startsWith('#!') || content.includes('\0')
}

/** The frontmatter of SKILL.md: the key-value lines between its opening and closing `---`. */
export function skillFrontmatter(skillMd: string): Map<string, string> {
  const lines = skillMd.split('\n')
  const fields = new Map<string, string>()
  if (lines[0]?.trim() !== '---') {
    return fields
  }
  for (const line of lines.slice(1)) {
    if (line.trimEnd() === '---') {
      break
    }
    const colon = line.indexOf(':')
    if (colon > 0) {
      fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
    }
  }
  return fields
}

function requestedTools(skillMd: string): string[] {
  return [...skillFrontmatter(skillMd)]
    .filter(([key]) => GRANT_KEYS.has(key))
    .map(([key, value]) => `${key}: ${value}`.slice(0, 256))
}

/** A reply Quirky can't read; nothing from it reaches a client. */
export class MercuryWireError extends Error {
  constructor(readonly method: string) {
    super(`Mercury answered ${method} in a form Quirky doesn't read.`)
  }
}

function absent(value: unknown): boolean {
  return value === null || value === undefined
}

function label(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 64) : 'unknown'
}

function text(value: unknown, method: string, max = 512): string {
  if (typeof value !== 'string' || value.length > max) {
    throw new MercuryWireError(method)
  }
  return value
}

function strings(value: unknown, method: string): string[] {
  if (!Array.isArray(value)) {
    throw new MercuryWireError(method)
  }
  return value.map((entry) => text(entry, method, 256))
}

function integer(value: unknown, method: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new MercuryWireError(method)
  }
  return Number(value)
}

function optionalInteger(value: unknown, method: string): number | null {
  return absent(value) ? null : integer(value, method)
}

function wireEnum<T extends string>(value: unknown, allowed: readonly T[], method: string): T {
  const match = allowed.find((entry) => entry === value)
  if (match === undefined) {
    throw new MercuryWireError(method)
  }
  return match
}
