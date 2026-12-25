// What the language tools of a Pi chat and Quirky say to each other: fixed questions about code,
// never a language server's own protocol. Quirky owns the servers and reads every file itself.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'

export const LANGUAGE_TOOLS_LIMITS = {
  /** Files one `check` looks at. */
  files: 8,
  locations: 100,
  /** Leaves an answer well inside one message of the bridge. */
  answerBytes: 24 * 1024,
  messageCharacters: 400
} as const

/** What the extension calls its tools. They only read. */
export const LANGUAGE_TOOL_NAMES = [
  'quirky_symbol',
  'quirky_definition',
  'quirky_references',
  'quirky_implementations',
  'quirky_diagnostics'
] as const

const count = z.number().int().nonnegative()
const ordinal = z.number().int().min(1).max(100_000_000)
const path = z.string().min(1).max(4096)
/** The SHA-256 of a file's bytes. */
const version = z.string().regex(/^[a-f0-9]{64}$/)

/** Lines and columns count from 1; a column counts UTF-16 units. */
const range = z.object({
  startLine: ordinal,
  startColumn: ordinal,
  endLine: ordinal,
  endColumn: ordinal
})

const location = z.discriminatedUnion('origin', [
  z.object({
    origin: z.literal('source'),
    path: z.string(),
    version,
    range,
    name: z.string().optional(),
    definition: z.boolean().optional()
  }),
  z.object({ origin: z.literal('dependency'), package: z.string(), name: z.string().optional() }),
  z.object({ origin: z.literal('standard_library'), name: z.string().optional() })
])

const partial = z.enum([
  'unresolved_imports',
  'configuration_errors',
  'outside_configuration',
  'overlay_omitted',
  'unreadable_source',
  'file_limit',
  'result_limit'
])

/** Why there is no answer. None of these means the code has nothing to find. */
const unavailable = z.object({
  status: z.literal('unavailable'),
  reason: z.enum([
    'unsupported_language',
    'server_missing',
    'server_failed',
    'busy',
    'timed_out',
    /** The chat's files are on a host that this Quirky can't read. */
    'peer_unsupported',
    'workspace_unavailable',
    'outside_workspace',
    'file_unavailable',
    /** The file is past what is looked through in a workspace of this size. */
    'workspace_too_large',
    'position_unavailable',
    /** The file no longer has the version that was asked about. */
    'version_unavailable',
    /** The file changed under every attempt. */
    'keeps_changing'
  ])
})

const answered = {
  status: z.literal('ok'),
  path: z.string(),
  version,
  /** The project file whose settings and files the answer covers; null when there is none. */
  configuration: z.string().nullable(),
  omitted: count,
  partial: z.array(partial)
}

const diagnostic = z.object({
  severity: z.enum(['error', 'warning', 'suggestion', 'message']),
  code: z.number().int(),
  message: z.string(),
  range
})

export const LANGUAGE_TOOLS_CONTRACT = {
  id: 'language-tools',
  name: 'Code navigation',
  // The tools only read, but they change what every request of the chat sends.
  access: 'write',
  needs: ['extension-tools', 'turn-context', 'tool-trace', 'turn-settlement'],
  requests: {
    /** Whether the workspace has code the tools can answer about. */
    useful: { params: z.object({}), result: z.object({ useful: z.boolean() }) },
    /** Keeps what a file holds right before the agent edits it, in memory only. */
    'before-edit': { params: z.object({ path }), result: z.object({ kept: z.boolean() }) },
    ask: {
      params: z.object({
        kind: z.enum(['symbol', 'definition', 'references', 'implementations']),
        path,
        line: ordinal,
        /** Where on the line, by column or by the name that stands there. */
        column: ordinal.optional(),
        symbol: z.string().min(1).max(256).optional(),
        /** The start of the version to answer for; the file as it is now without it. */
        version: z
          .string()
          .regex(/^[a-f0-9]{8,64}$/)
          .optional()
      }),
      result: z.discriminatedUnion('status', [
        z.object({
          ...answered,
          position: z.object({ line: ordinal, column: ordinal }),
          symbol: z
            .object({
              kind: z.string(),
              signature: z.string(),
              documentation: z.string(),
              range
            })
            .nullable(),
          locations: z.array(location)
        }),
        unavailable
      ])
    },
    /** Checks the given files, or without any those the agent edited. */
    check: {
      params: z.object({
        paths: z.array(path).max(LANGUAGE_TOOLS_LIMITS.files),
        /** Something may have changed files without a `before-edit`, such as a shell command. */
        missedEdits: z.boolean(),
        /** Nobody asked for it, so nothing is checked where that is too much for a server. */
        automatic: z.boolean()
      }),
      result: z.object({
        files: z.array(
          z.discriminatedUnion('status', [
            z.object({
              ...answered,
              /** Problems that aren't there with the agent's edits taken back. */
              introduced: z.array(diagnostic),
              existing: z.array(diagnostic),
              /** `partly`: some may be in the wrong list. `none`: not compared, all are in `existing`. */
              compared: z.enum(['fully', 'partly', 'none'])
            }),
            unavailable.extend({ path: z.string() })
          ])
        ),
        /** Edited files beyond the limit, which were not checked. */
        unchecked: count
      })
    }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

type Requests = (typeof LANGUAGE_TOOLS_CONTRACT)['requests']
export type LanguageToolsQuestion = z.infer<Requests['ask']['params']>
export type LanguageToolsAnswer = z.infer<Requests['ask']['result']>
export type LanguageToolsCheckRequest = z.infer<Requests['check']['params']>
export type LanguageToolsCheck = z.infer<Requests['check']['result']>
export type LanguageToolsFile = LanguageToolsCheck['files'][number]
export type LanguageToolsDiagnostic = z.infer<typeof diagnostic>
export type LanguageToolsRefusal = z.infer<typeof unavailable>['reason']
