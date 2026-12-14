import { readGitCommandFailureText } from './git-command-failure-text'

export function isUnsupportedMergeTreeWriteTreeError(error: unknown): boolean {
  const output = readGitCommandFailureText(error)
  return (
    /(?:unknown|invalid|unrecognized) option(?::|\s+)[`']?(?:--?)?write-tree[`']?(?:\s|$)/i.test(
      output
    ) ||
    /unknown rev [`']?--write-tree[`']?(?:\s|$)/i.test(output) ||
    /usage:\s*git merge-tree\s+<base-tree>\s+<branch1>\s+<branch2>/i.test(output)
  )
}

export function isUnsupportedMergeTreeMergeBaseError(error: unknown): boolean {
  const output = readGitCommandFailureText(error)
  return /(?:unknown|invalid|unrecognized) option(?::|\s+)[`']?(?:--?)?merge-base[`']?(?:\s|$)/i.test(
    output
  )
}
