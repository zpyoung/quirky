import type {
  LanguageDiagnostic,
  LanguageLocation,
  LanguageNavigationQuery,
  LanguageOverlay,
  LanguagePartialReason
} from '../../shared/plugins/language-navigation'

export type LanguageQuestionKind = LanguageNavigationQuery['kind']
export type SourcePosition = { line: number; column: number }

/** One question about one document version. Paths are relative to the workspace. */
export type LanguageQuestion = {
  kind: LanguageQuestionKind
  document: { relativePath: string; contentDigest: string }
  position: SourcePosition | null
  limit: number
}

export type LanguageAnswer =
  | {
      status: 'ok'
      generation: string
      configuration: string | null
      locations: LanguageLocation[]
      diagnostics: LanguageDiagnostic[]
      omitted: number
      partial: LanguagePartialReason[]
    }
  | { status: 'stale' | 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | 'document_unavailable'
        | 'position_unavailable'
        | 'configuration_unavailable'
        | 'unsupported_language'
        | 'busy'
        | 'server_missing'
        | 'server_failed'
        | 'unreadable'
    }

export type LanguageServerStart = {
  type: 'start'
  /** Holds the compiler and its library files. */
  compilerDirectory: string
  root: string
  /** The project file to use, or null for the one at the workspace root, if any. */
  configuration: string | null
}

export type LanguageServerQuestion = {
  type: 'question'
  id: number
  /** The files the server may read. Sent only when it differs from the last one sent. */
  sources?: string[]
  overlays: LanguageOverlay[]
  question: LanguageQuestion
  /** Exists once nobody waits for the answer. The server is busy, so it cannot be told. */
  cancelPath: string
}

export type LanguageServerMessage = LanguageServerStart | LanguageServerQuestion
export type LanguageServerReply = { type: 'answer'; id: number; answer: LanguageAnswer }

export type LanguageWorkspace = {
  workspaceId: string
  kind: 'git' | 'folder'
  root: string
  /** Which folder stands at the root, so a replaced one gets a server of its own. */
  rootIdentity: string
}

export type LanguageTarget = {
  workspace: LanguageWorkspace
  configuration: string | null
}
