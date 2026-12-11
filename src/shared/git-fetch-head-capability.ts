import { readGitCommandFailureText } from './git-command-failure-text'

export function isNoWriteFetchHeadUnsupportedError(error: unknown): boolean {
  const output = readGitCommandFailureText(error)
  return /(?:unknown|invalid|unrecognized) option(?::\s*|\s+)[`']?(?:--?)?no-write-fetch-head[`']?(?:\s|$)/i.test(
    output
  )
}
