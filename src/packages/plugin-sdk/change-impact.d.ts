// What the `change-impact` module asks Quirky about the code that depends on a change.

import type { LanguageToolsMessages } from './language-tools.js'

type CodeRequests = LanguageToolsMessages['requests']

/** Why there is no answer. None of these means that nothing depends on the code. */
type NoImpactAnswer = {
  status: 'unavailable'
  reason:
    | 'no-provider'
    | 'not-enabled'
    | 'not-granted'
    | 'outdated'
    | 'peer-unsupported'
    | 'workspace-unavailable'
    | 'not-indexed'
    | 'not-found'
    | 'no-edits'
    | 'cursor-expired'
    | 'failed'
  detail?: string | undefined
}

/** One step from a change to the code that depends on it. `id` is the plugin's own. */
export type ImpactStep = {
  id: string
  parent: string | null
  depth: number
  direction: 'start' | 'downstream' | 'upstream'
  kind: string
  /** Only `resolved` is named by the source. Everything else is inferred, and `reason` says how. */
  status: 'resolved' | 'candidate' | 'ambiguous' | 'dynamic' | 'unresolved'
  reason?: string | undefined
  at: {
    path: string
    line: number | null
    symbol: string | null
    surface: string
    test: boolean
  } | null
  cited: { path: string; line: number } | null
  names: string | null
  via?: string | undefined
  alternatives: string[]
  /** It is about the source from before the agent's edits. */
  before: boolean
}

type ImpactPage = { steps: ImpactStep[]; cursor: string | null; remaining: number }

/** A plugin the chat is granted owns the index. Quirky binds every question to the chat's workspace,
 *  and a cursor ends with the grant or the source it was made for. */
export type ChangeImpactMessages = {
  requests: {
    available: {
      params: Record<string, never>
      result: { status: 'ready'; provider: string } | NoImpactAnswer
    }
    'before-edit': CodeRequests['before-edit']
    ask: {
      params: {
        question: 'change_impact' | 'trace_flow'
        /** Null for the files the agent edited in this chat. */
        start:
          | { path: string; symbol?: string | undefined }
          | {
              transport: string
              name: string
              provider?: string | undefined
              version?: number | undefined
            }
          | null
        missedEdits: boolean
      }
      result:
        | { status: 'building'; done: number; total: number }
        | ({
            status: 'ok'
            provider: string
            generation: string
            contracts: {
              path: string
              symbol: string
              line: number | null
              change: 'added' | 'removed' | 'signature' | 'through' | 'body'
              exported: boolean
            }[]
            contractsOmitted: number
            surfaces: { surface: string; code: number; tests: number }[]
            unaffected: number
            tests: {
              /** Null when only an import ties the test to what changed. */
              step: string | null
              path: string
              symbol: string | null
              line: number | null
              uses: string
            }[]
            testsOmitted: number
            checks: { id: string; title: string; how: 'run' | 'ci' | 'skip' | 'none' }[]
            owners:
              | { status: 'none' }
              | { status: 'unreadable' }
              | {
                  status: 'known'
                  mechanisms: { id: string; domain: string; rule: string; stale: boolean }[]
                }
            gaps: string[]
            offers: string[]
          } & ImpactPage)
        | NoImpactAnswer
    }
    more: { params: { cursor: string }; result: ({ status: 'ok' } & ImpactPage) | NoImpactAnswer }
    expand: {
      params: { step: string }
      result:
        | {
            status: 'ok'
            step: ImpactStep
            citations: {
              role: string
              path: string
              line: number
              endLine: number
              version: string
            }[]
            branches: { kind: string; line: number }[]
            effects: { kind: string; name: string; line: number }[]
            alternatives: string[]
            alternativesOmitted: number
          }
        | NoImpactAnswer
    }
    problems: {
      params: { paths: string[]; missedEdits: boolean }
      result: CodeRequests['check']['result']
    }
    navigate: {
      params: {
        kind: 'definition' | 'references'
        path: string
        line?: number | undefined
        symbol: string
      }
      result: CodeRequests['ask']['result']
    }
  }
  events: Record<never, never>
  commands: Record<never, never>
}
