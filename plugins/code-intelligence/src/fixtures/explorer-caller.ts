import type { CitationCheck, CitedLines, Context, Invocation } from '@quirky/plugin-sdk'
import type { ReviewNotesContext } from '@quirky/plugin-sdk'
import { explorerCommands } from '../explorer/explorer-commands'
import type { ExplorerContext } from '../explorer/explorer-scope'
import { pairedWorkspaceId, pairedWorkspaceKey } from '../paired-workspace-ids'
import type { IndexContext } from '../refresh/index-context'
import type { indexedWorkspace } from './indexed-workspace'

type Host = Pick<Context, 'fileReferences'>['fileReferences']

/** Stands in for the host's cited lines: a reference here is the citation itself. */
export function citingFiles() {
  const state = {
    cited: [] as CitedLines[],
    opened: [] as CitedLines[],
    check: { state: 'available' } as CitationCheck
  }
  const unused = async () => {
    throw new Error('unused')
  }
  const files: Host = {
    pick: unused,
    inspect: unused,
    open: unused,
    async cite({ citations }) {
      state.cited.push(...citations)
      return {
        results: citations.map((citation) => ({
          ...state.check,
          ...(state.check.state === 'available' ? { reference: JSON.stringify(citation) } : {})
        }))
      }
    },
    async openCited({ reference }) {
      if (state.check.state !== 'available') {
        return { opened: false, result: state.check }
      }
      state.opened.push(JSON.parse(reference))
      return { opened: true, result: state.check }
    }
  }
  return { state, files }
}

type Note = Parameters<ReviewNotesContext['add']>[0]

/** Stands in for the review notes of the host, which keeps one note for each key. */
export function reviewNotes() {
  const state = {
    added: [] as Note[],
    sent: new Set<string>(),
    /** Every call that could change something. */
    writes: 0,
    answer: null as Awaited<ReturnType<ReviewNotesContext['add']>>['status'] | null
  }
  const notes: ReviewNotesContext = {
    async add(note) {
      state.writes += 1
      if (state.answer) {
        return { status: state.answer }
      }
      if (state.added.some(({ key }) => key === note.key)) {
        return { status: 'already_added' }
      }
      state.added.push(note)
      return { status: 'added' }
    },
    async status({ keys, workspaceId }) {
      return {
        notes: state.added
          .filter((note) => note.workspaceId === workspaceId && keys.includes(note.key))
          .map(({ key }) => ({ key, state: state.sent.has(key) ? 'sent' : 'open' }))
      }
    }
  }
  return { state, notes }
}

/** The answer a paired device gets when a window gets this one. */
export const pairedAnswer = (answer: unknown, workspaceId: string, directory: string): unknown =>
  JSON.parse(
    JSON.stringify(answer).replaceAll(
      JSON.stringify(workspaceId),
      JSON.stringify(pairedWorkspaceId(workspaceId, pairedWorkspaceKey(directory)))
    )
  )

/** Runs the panel's commands as one kind of caller. */
export function explorerCaller(
  {
    directory,
    host,
    open
  }: Pick<ReturnType<typeof indexedWorkspace>, 'directory' | 'host' | 'open'>,
  kind: Invocation['kind'] = 'desktop'
) {
  const { state, files } = citingFiles()
  const review = reviewNotes()
  const contextOf = (base: IndexContext): ExplorerContext => ({
    ...base,
    fileReferences: files,
    reviewNotes: review.notes
  })
  const ask = (
    command: string,
    input: Record<string, unknown> = {},
    context = contextOf(host.context(directory, kind, true))
  ) => explorerCommands[command]!(context, { projectKey: host.projectKey, ...input }, open)
  return {
    ask,
    citations: state,
    review: review.state,
    context: () => contextOf(host.context(directory, kind, true))
  }
}
