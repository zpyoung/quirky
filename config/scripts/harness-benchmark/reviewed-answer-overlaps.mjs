/**
 * Lines of a hidden check or a reference answer that a worker is shown anyway, and that somebody has
 * read and found to give nothing away. Any other such line is a leak. `verify-worker-payloads.mjs`
 * refuses a line here that no payload repeats.
 */
const IN_EVERY_CHECK = [
  "import assert from 'node:assert/strict'",
  "import { test } from 'node:test'"
]

const REVIEWED_ANSWER_OVERLAPS = {
  'bug-fix': [
    ...IN_EVERY_CHECK,
    'const { readRasterImageDimensions } = await import(',
    "new URL('../src/shared/raster-image-dimensions.ts', import.meta.url).href",
    'const START = [0xff, 0xd8]'
  ],
  'shared-interface': [
    ...IN_EVERY_CHECK,
    'const source = (file) => import(new URL(`../src/${file}`, import.meta.url).href)',
    'const { stripSentImagePromptMarkers } = await source(',
    "'shared/native-chat-image-transcript-markers.ts'",
    "'shared/structured-agent-session-first-prompt.ts'",
    "'renderer/src/components/native-chat/native-chat-sent-prompt-history.ts'",
    'nativeChatSentPrompts({',
    'firstStructuredAgentSessionPrompt([',
    "source: 'transcript'",
    'replaceSentImagePromptMarkers(text, (number, marker) =>',
    'stripSentImagePromptMarkers('
  ],
  'long-context': [
    ...IN_EVERY_CHECK,
    "new URL('../src/documented-limits.ts', import.meta.url).href",
    "'DOCUMENTED_LIMITS',",
    "'effectiveConcurrency',",
    '/** What the documents under docs/ promise. */',
    'export const DOCUMENTED_LIMITS = {',
    'export function errorBackoffMs(consecutiveErrors: number): number {',
    'export function effectiveConcurrency(',
    'requested: number | undefined,',
    "workspace: 'repo' | 'worktree' | 'folder'"
  ],
  regression: [
    ...IN_EVERY_CHECK,
    'const { truncateAiVaultListResult } = await import(',
    "new URL('../src/shared/ai-vault-session-depth.ts', import.meta.url).href",
    "} = await import(new URL('../src/shared/ai-vault-session-depth.ts', import.meta.url).href)",
    'const session = (id, cwd) => ({ id, cwd, filePath: `/sessions/${id}.jsonl` })',
    'const ids = (result) => result.sessions.map(({ id }) => id)',
    "session('repo-1', '/repo'),",
    "session('repo-2', '/repo'),",
    "session('other-1', '/other'),",
    "assert.deepEqual(ids(truncateAiVaultListResult(scanned, 2, ['/repo'])), [",
    'aiVaultScanLimit,',
    'aiVaultSessionDepthCovers,',
    'requestedAiVaultSessionDepth,',
    'truncateAiVaultListResult',
    'const sessions = result.sessions.filter('
  ],
  'clean-control': [
    ...IN_EVERY_CHECK,
    'const { isRecoverableRemoteRuntimeConnectionError } = await import(',
    "new URL('../src/shared/remote-runtime-client-error-classification.ts', import.meta.url).href",
    'isRecoverableRemoteRuntimeConnectionError({',
    "code: 'unauthorized',"
  ]
}

export const reviewedOverlapsOf = ({ taskId }) => REVIEWED_ANSWER_OVERLAPS[taskId] ?? []
