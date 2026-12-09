import type { IMarkdownString } from 'monaco-editor'
import type { GitBlameCommit } from '../../../../../shared/git-blame-types'
import { translate } from '@/i18n/i18n'
import { formatUiCoarseRelativeTime } from '@/i18n/relative-time-format'
import type { LineBlame } from './focused-line-blame'

export function formatLineBlameSummary(line: LineBlame, now = Date.now()): string {
  if (line.kind === 'uncommitted') {
    return translate('editor.gitBlame.uncommitted', 'Uncommitted changes')
  }
  return `${line.commit.author}, ${formatUiCoarseRelativeTime(line.commit.authorTime - now)}`
}

export function formatBlameCommitDetails(commit: GitBlameCommit): {
  author: string
  date: string
  shortOid: string
  summary: string
} {
  return {
    author: commit.authorEmail ? `${commit.author} <${commit.authorEmail}>` : commit.author,
    date: new Date(commit.authorTime).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }),
    shortOid: commit.oid.slice(0, 8),
    summary: commit.summary
  }
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, '\\$&')
}

export function blameHoverMarkdown(commit: GitBlameCommit): IMarkdownString {
  const { author, date, shortOid, summary } = formatBlameCommitDetails(commit)
  return {
    value: [
      `**${escapeMarkdown(author)}**`,
      `${escapeMarkdown(date)} · \`${shortOid}\``,
      escapeMarkdown(summary)
    ].join('\n\n')
  }
}
