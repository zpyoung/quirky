import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach } from 'vitest'
import { normalizeHookPayload } from './agent-hook-listener'
import type { AgentHookSource } from './agent-hook-relay'
import {
  createHookListenerState,
  seedLegacyAgentStatusForTests,
  type HookListenerState
} from './agent-hook-listener/listener-state'
import { makePaneKey } from './stable-pane-id'

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
export const PANE_KEY = makePaneKey('tab-1', LEAF_ID)
export const CLAUDE_PROMPT_ID = '22222222-2222-4222-8222-222222222222'
export const CLAUDE_PREVIOUS_PROMPT_ID = '33333333-3333-4333-8333-333333333333'

export function normalizeAndAccept(
  state: HookListenerState,
  source: Parameters<typeof normalizeHookPayload>[1],
  payload: Record<string, unknown>
): ReturnType<typeof normalizeHookPayload> {
  const event = normalizeHookPayload(state, source, { paneKey: PANE_KEY, payload }, 'production')
  if (event) {
    seedLegacyAgentStatusForTests(state, event)
  }
  return event
}

/** Envelope fields a managed hook script stamps beside the payload. */
export const SCRIPT_ENVELOPE = {
  tabId: 'tab-1',
  worktreeId: 'wt',
  env: 'production',
  version: '1'
}

/** One pane's hooks for one source, so a test states only what each hook says. */
export function hookPane(
  source: AgentHookSource,
  state: HookListenerState = createHookListenerState(),
  paneKey: string = PANE_KEY
) {
  /** An undefined payload posts a body with no `payload` key at all. */
  const post = (payload?: unknown, envelope: Record<string, unknown> = {}) =>
    normalizeHookPayload(
      state,
      source,
      { paneKey, ...envelope, ...(payload === undefined ? {} : { payload }) },
      'production'
    )
  /** `post`, then stores the published row as the hook server does. */
  const accept = (payload: unknown, envelope?: Record<string, unknown>) => {
    const event = post(payload, envelope)
    if (event) {
      seedLegacyAgentStatusForTests(state, event)
    }
    return event
  }
  return { state, post, accept }
}

/** Temp directories that are removed after each test of the calling file. */
export function trackTempDirs(prefix: string): () => string {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  return () => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
}

export function toJsonl(records: readonly unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

export function writeJsonl(path: string, records: readonly unknown[]): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, toJsonl(records))
  return path
}

/** Hook payloads recorded from a real CLI run, one JSON object per line. */
export function readCapturedHooks<T = Record<string, unknown>>(fileName: string): T[] {
  return readFileSync(join(__dirname, '__fixtures__', fileName), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      // JSON.parse returns any; the runtime guard below is what actually proves the shape.
      const parsed = JSON.parse(line)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Captured hook must be an object')
      }
      return parsed
    })
}
