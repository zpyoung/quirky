// What the `language-tools` module asks Quirky about code, and what it answers.

/** Lines and columns count from 1; a column counts UTF-16 units. */
type SourceRange = { startLine: number; startColumn: number; endLine: number; endColumn: number }
type CodeProblem = {
  severity: 'error' | 'warning' | 'suggestion' | 'message'
  code: number
  message: string
  range: SourceRange
}
/** Why there is no answer. None of these means the code has nothing to find. */
type NoCodeAnswer = {
  status: 'unavailable'
  reason:
    | 'unsupported_language'
    | 'server_missing'
    | 'server_failed'
    | 'busy'
    | 'timed_out'
    | 'peer_unsupported'
    | 'workspace_unavailable'
    | 'outside_workspace'
    | 'file_unavailable'
    | 'workspace_too_large'
    | 'position_unavailable'
    | 'version_unavailable'
    | 'keeps_changing'
}
type CodeAnswer = {
  status: 'ok'
  path: string
  /** The SHA-256 of the file's bytes that the answer is about. */
  version: string
  configuration: string | null
  omitted: number
  partial: (
    | 'unresolved_imports'
    | 'configuration_errors'
    | 'outside_configuration'
    | 'overlay_omitted'
    | 'unreadable_source'
    | 'file_limit'
    | 'result_limit'
  )[]
}

/** Quirky owns the language servers and reads the files. Paths are absolute in a question and
 *  relative to the workspace in an answer. */
export type LanguageToolsMessages = {
  requests: {
    useful: { params: Record<string, never>; result: { useful: boolean } }
    /** Keeps what the file holds, so later problems can be told from older ones. */
    'before-edit': { params: { path: string }; result: { kept: boolean } }
    ask: {
      params: {
        kind: 'symbol' | 'definition' | 'references' | 'implementations'
        path: string
        line: number
        column?: number | undefined
        symbol?: string | undefined
        version?: string | undefined
      }
      result:
        | (CodeAnswer & {
            position: { line: number; column: number }
            symbol: {
              kind: string
              signature: string
              documentation: string
              range: SourceRange
            } | null
            locations: (
              | {
                  origin: 'source'
                  path: string
                  version: string
                  range: SourceRange
                  name?: string | undefined
                  definition?: boolean | undefined
                }
              | { origin: 'dependency'; package: string; name?: string | undefined }
              | { origin: 'standard_library'; name?: string | undefined }
            )[]
          })
        | NoCodeAnswer
    }
    /** No paths means the files the agent edited. */
    check: {
      params: {
        paths: string[]
        /** Files may have changed without a `before-edit`, as by a shell command. */
        missedEdits: boolean
        /** Nobody asked for it, so nothing is checked where that is too much for a server. */
        automatic: boolean
      }
      result: {
        files: (
          | (CodeAnswer & {
              introduced: CodeProblem[]
              existing: CodeProblem[]
              compared: 'fully' | 'partly' | 'none'
            })
          | (NoCodeAnswer & { path: string })
        )[]
        unchecked: number
      }
    }
  }
  events: Record<never, never>
  commands: Record<never, never>
}
