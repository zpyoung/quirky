import { createHash } from 'node:crypto'
import {
  REVIEW_NOTE_LIMITS,
  reviewNoteAddParams,
  reviewNoteAddResult,
  reviewNoteStatusParams,
  reviewNoteStatusResult,
  type ReviewNoteAddParams,
  type ReviewNoteAddResult
} from '../../shared/plugins/review-notes'
import type { DiffComment } from '../../shared/diff-comment-types'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { ProjectSourceAccess } from './plugin-project-source-access'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'

export type ReviewNoteMethod = 'reviewNotes.add' | 'reviewNotes.status'

/** The review notes a user keeps on one workspace, wherever its host stores them. */
export type ReviewNotesPort = {
  /** Null when the workspace is gone. */
  read: (workspaceId: string) => Promise<readonly DiffComment[] | null>
  /** False when the workspace is gone. */
  add: (workspaceId: string, note: Omit<DiffComment, 'worktreeId'>) => Promise<boolean>
}

const digest = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** Says who wrote a note, so that no plugin can put words into the mouth of the user. */
const signed = (plugin: ValidDiscoveredPlugin, body: string) =>
  `Suggested by ${plugin.manifest.name}.\n\n${body}`

/** Lets a plugin put a suggestion among the review notes, where the user decides what becomes of it. */
export class PluginReviewNotes {
  private readonly access: ProjectSourceAccess
  /** One at a time for each plugin, so two clicks can't both find a note missing. */
  private readonly adding = new Map<string, Promise<unknown>>()

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: {
      reviewNotes?: ReviewNotesPort
      projectGrants?: ProjectGrantsSource
    } = {}
  ) {
    this.access = new ProjectSourceAccess('reviewNotes', catalog, deps.projectGrants)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: ReviewNoteMethod,
    input: unknown,
    check: () => void
  ) {
    const { reviewNotes: port } = this.deps
    if (!port) {
      throw new Error('unsupported_contract')
    }
    if (method === 'reviewNotes.add') {
      const note = reviewNoteAddParams.parse(input)
      const authorize = () =>
        this.access.authorize(plugin, note.projectKey, note.workspaceId, check)
      await authorize()
      const before = this.adding.get(plugin.pluginKey)
      const added = (async () => {
        await before?.catch(() => {})
        return this.add(plugin, note, port, authorize)
      })()
      this.adding.set(plugin.pluginKey, added)
      try {
        return reviewNoteAddResult.parse({ status: await added })
      } finally {
        if (this.adding.get(plugin.pluginKey) === added) {
          this.adding.delete(plugin.pluginKey)
        }
      }
    }
    const { projectKey, workspaceId, keys } = reviewNoteStatusParams.parse(input)
    await this.access.authorize(plugin, projectKey, workspaceId, check)
    const notes = new Map((await port.read(workspaceId))?.map((note) => [note.id, note]))
    await this.access.authorize(plugin, projectKey, workspaceId, check)
    return reviewNoteStatusResult.parse({
      notes: [...new Set(keys)].flatMap((key) => {
        const note = notes.get(noteId(plugin, key))
        return note ? [{ key, state: note.sentAt === undefined ? 'open' : 'sent' }] : []
      })
    })
  }

  revokePlugin(pluginKey: string): void {
    this.adding.delete(pluginKey)
  }

  private async add(
    plugin: ValidDiscoveredPlugin,
    { workspaceId, key, path, lines, body }: ReviewNoteAddParams,
    port: ReviewNotesPort,
    authorize: () => Promise<void>
  ): Promise<ReviewNoteAddResult['status']> {
    const notes = await port.read(workspaceId)
    // The grant can end while an earlier note is still being added.
    await authorize()
    if (!notes) {
      return 'unavailable'
    }
    const id = noteId(plugin, key)
    if (notes.some((note) => note.id === id)) {
      return 'already_added'
    }
    const own = notes.filter((note) => note.id.startsWith(ownPrefix(plugin)))
    if (own.length >= REVIEW_NOTE_LIMITS.notes) {
      return 'too_many_notes'
    }
    const { start, end } = lines
    const added = await port.add(workspaceId, {
      id,
      filePath: path,
      source: 'diff',
      ...(start === end ? {} : { startLine: start }),
      lineNumber: end,
      body: signed(plugin, body),
      createdAt: Date.now(),
      side: 'modified'
    })
    return added ? 'added' : 'unavailable'
  }
}

const ownPrefix = ({ pluginKey }: ValidDiscoveredPlugin) =>
  `plugin-${digest(pluginKey).slice(0, 16)}-`
const noteId = (plugin: ValidDiscoveredPlugin, key: string) =>
  `${ownPrefix(plugin)}${digest(plugin.pluginKey, key).slice(0, 32)}`
