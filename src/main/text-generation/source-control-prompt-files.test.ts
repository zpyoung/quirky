import { existsSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommitMessagePlan } from '../../shared/commit-message-plan'
import {
  createPromptFileDirectory,
  promptFilePlanAsStdin,
  removePromptFileDirectory,
  stageLocalPromptFiles
} from './source-control-prompt-files'

const plan: CommitMessagePlan = {
  binary: 'omp',
  args: ['--print', '@{prompt-file}', '--verbose'],
  stdinPayload: null,
  promptFile: { content: 'diff --git a/a b/a', argIndex: 1 },
  label: 'OMP'
}

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    removePromptFileDirectory(directory)
  }
})

describe('source control prompt files', () => {
  it('stages the prompt as an owner-only @file argument and removes it with the directory', () => {
    const directory = createPromptFileDirectory()
    directories.push(directory)
    const staged = stageLocalPromptFiles(plan, directory)
    const attachment = staged.args[1]
    expect(attachment).toMatch(/^@.*prompt-1\.txt$/)
    expect(readFileSync(attachment.slice(1), 'utf8')).toBe('﻿diff --git a/a b/a')
    removePromptFileDirectory(directory)
    expect(existsSync(attachment.slice(1))).toBe(false)
  })

  it('sends the prompt over stdin where the host cannot stage files', () => {
    expect(promptFilePlanAsStdin(plan)).toMatchObject({
      args: ['--print', '--verbose'],
      stdinPayload: 'diff --git a/a b/a'
    })
  })
})
