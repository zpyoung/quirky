import type { CitationCheck, CitedLines, Context, Invocation } from '@quirky/plugin-sdk'
import { explorerCommands } from '../explorer/explorer-commands'
import type { ExplorerContext } from '../explorer/explorer-scope'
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
  const contextOf = (base: IndexContext): ExplorerContext => ({ ...base, fileReferences: files })
  const ask = (
    command: string,
    input: Record<string, unknown> = {},
    context = contextOf(host.context(directory, kind))
  ) => explorerCommands[command]!(context, { projectKey: host.projectKey, ...input }, open)
  return { ask, citations: state, context: () => contextOf(host.context(directory, kind)) }
}
