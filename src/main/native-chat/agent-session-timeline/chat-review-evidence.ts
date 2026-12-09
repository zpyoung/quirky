import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import { agentJournalToolCallLifecycle } from '../../../shared/agent-journal-tool-call-lifecycle'
import { stripAnsiEscapeSequences } from '../../../shared/ansi-escape-sequences'
import { isCommandToolName } from '../../../shared/native-chat-tool-activity'
import { nativeChatFullCommand } from '../../../shared/native-chat-tool-input-text'
import { chatReviewLink, type ChatReviewLink } from '../../../shared/native-chat-review'
import {
  parseGitHubRemoteIdentity,
  type GitHubRemoteIdentity
} from '../../github/github-remote-identity-parsing'

export type ChatReviewPush = { remote: GitHubRemoteIdentity; branch: string; headPrefix: string }
export type ChatReviewEvidence = { opened: ChatReviewLink[]; pushes: ChatReviewPush[] }

const HEREDOC =
  /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n(?:(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)|[\s\S]*$)/gu
const SHELL_LITERAL = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*|\\\n|\\[\s\S]/gmu
const START = String.raw`(?:^|[;&|\n])[ \t]*(?:(?:\w+=\S*|env|time|nohup|timeout\s+\S+)\s+)*`
const CREATE = new RegExp(`${START}(gh\\s+pr|glab\\s+mr)\\s+create(?=$|[\\s;&|])`, 'gu')
const PUSH = new RegExp(`${START}git\\s+push(?=$|[\\s;&|])`, 'u')
const PRINTS_REVIEW_URLS =
  /\b(?:gh\s+(?:pr\s+(?:list|status|view)|search\s+prs|api)|glab\s+(?:mr\s+(?:list|view)|api)|echo|printf)\b/u
const NON_PUBLISHING_PUSH =
  /(?:^|[\s"'])(?:--(?:dry-run|delete)|-[a-zA-Z]*[nd][a-zA-Z]*)(?=$|[\s"';&|])/u
const HUMAN_UPDATE = /^ [ +] [a-f0-9]+\.\.\.?([a-f0-9]{7,64}) +\S+ -> (\S+)(?: \(.*\))?$/u
const PORCELAIN_UPDATE =
  /^[ +]\t[^\t:]*:(refs\/heads\/[^\t]+)\t[a-f0-9]+\.\.\.?([a-f0-9]{7,64})(?: \(.*\))?$/u

function readPushes(output: string): ChatReviewPush[] {
  const pushes: ChatReviewPush[] = []
  let remote: GitHubRemoteIdentity | null = null
  for (const line of output.split(/\r?\n/u)) {
    if (line.startsWith('To ')) {
      remote = parseGitHubRemoteIdentity(line.slice(3).trim())
      continue
    }
    if (!remote) {
      continue
    }
    const human = HUMAN_UPDATE.exec(line)
    const porcelain = human ? null : PORCELAIN_UPDATE.exec(line)
    const branch = human?.[2] ?? porcelain?.[1]
    const headPrefix = human?.[1] ?? porcelain?.[2]
    if (branch && headPrefix && (!branch.startsWith('refs/') || branch.startsWith('refs/heads/'))) {
      pushes.push({ remote, branch: branch.replace(/^refs\/heads\//u, ''), headPrefix })
    }
  }
  return pushes
}

function plainOutput(raw: string): string {
  if (raw.startsWith('{')) {
    try {
      const value: unknown = JSON.parse(raw)
      if (
        value &&
        typeof value === 'object' &&
        'output' in value &&
        typeof value.output === 'string'
      ) {
        return stripAnsiEscapeSequences(value.output)
      }
    } catch {
      // Non-JSON command output can begin with a brace.
    }
  }
  return stripAnsiEscapeSequences(raw)
}

/** A URL mentioned by the agent is not evidence that this command opened a review. */
export function chatReviewEvidence(call: AgentJournalToolCallItem): ChatReviewEvidence | null {
  const lifecycle = agentJournalToolCallLifecycle(call)
  if ((lifecycle !== 'completed' && lifecycle !== 'failed') || !isCommandToolName(call.name)) {
    return null
  }
  const rawCommand = nativeChatFullCommand(call.input)
  const output = call.output
  if (
    !rawCommand ||
    !output?.head ||
    output.truncated ||
    rawCommand.length > 32_768 ||
    output.head.length > 64_000
  ) {
    return null
  }
  const script = rawCommand.replace(HEREDOC, '<<')
  const code = script.replace(SHELL_LITERAL, (value) => (value === '\\\n' ? '' : "''"))
  const creates = [...code.matchAll(CREATE)]
  const pushes = PUSH.test(code) && !NON_PUBLISHING_PUSH.test(script)
  if (!creates.length && !pushes) {
    return null
  }
  const text = plainOutput(output.head)
  const opened = new Map<string, ChatReviewLink>()
  if (creates.length && !PRINTS_REVIEW_URLS.test(code)) {
    const github = creates.some((match) => match[1].startsWith('gh'))
    const gitlab = creates.some((match) => match[1].startsWith('glab'))
    for (const [, raw] of text.matchAll(/^[ \t]*(https?:\/\/\S+)[ \t]*\r?$/gmu)) {
      const link = chatReviewLink(raw)
      if (link && (link.provider === 'github' ? github : gitlab)) {
        opened.set(link.url, link)
      }
    }
  }
  const evidence = {
    opened: opened.size <= creates.length ? [...opened.values()] : [],
    pushes: pushes ? readPushes(text) : []
  }
  return evidence.opened.length || evidence.pushes.length ? evidence : null
}
