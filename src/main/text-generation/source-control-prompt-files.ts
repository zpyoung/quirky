import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getUtf8ChunkEndIndex } from '../../shared/utf8-byte-limits'
import type { CommitMessagePlan } from '../../shared/commit-message-plan'

// Under the 5 MiB text attachment cap of the agents that take prompts as @files, less the BOM.
const PAYLOAD_BYTES = 5 * 1024 * 1024 - 3

export function* promptFileContents(content: string): Generator<string> {
  for (let start = 0; start < content.length;) {
    const end = getUtf8ChunkEndIndex(content, start, PAYLOAD_BYTES)
    yield `﻿${content.slice(start, end)}`
    start = end
  }
}

/** The plan with its prompt written to owner-only files under `directory`, passed as @path arguments. */
export function stageLocalPromptFiles(
  plan: CommitMessagePlan,
  directory: string
): CommitMessagePlan {
  if (!plan.promptFile) {
    return plan
  }
  const attachments: string[] = []
  for (const content of promptFileContents(plan.promptFile.content)) {
    const path = join(directory, `prompt-${attachments.length + 1}.txt`)
    writeFileSync(path, content, { mode: 0o600 })
    attachments.push(`@${path}`)
  }
  const args = [...plan.args]
  args.splice(plan.promptFile.argIndex, 1, ...attachments)
  return { ...plan, args }
}

export function createPromptFileDirectory(): string {
  return mkdtempSync(join(tmpdir(), 'quirky-generation-'))
}

export function removePromptFileDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true })
}

/** The plan an execution host with no file staging runs: the prompt goes over stdin instead. */
export function promptFilePlanAsStdin(plan: CommitMessagePlan): CommitMessagePlan {
  if (!plan.promptFile) {
    return plan
  }
  const { promptFile, ...rest } = plan
  return {
    ...rest,
    args: plan.args.filter((_, index) => index !== promptFile.argIndex),
    stdinPayload: promptFile.content
  }
}
