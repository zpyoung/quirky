import type { PRComment } from '../../../../../../shared/github/comment-types'
import type {
  GitHubOwnerRepo,
  GitHubPRFile
} from '../../../../../../shared/github/pull-request-types'
import type { TaskSourceContext } from '../../../../../../shared/task-source-context'
import type { MentionOption } from '../mentions/options'

/** What every comment in one issue or pull request shares: its repository, files and reply state. */
export type ConversationThread = {
  itemType: 'issue' | 'pr'
  itemNumber: number
  repoPath: string | null
  repoId: string
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  files: GitHubPRFile[]
  headSha: string | undefined
  baseSha: string | undefined
  markdownGitHubRepo: { owner: string; repo: string; host?: string } | null
  mentionOptions: MentionOption[]
  replyingTo: number | null
  onToggleReply: (commentId: number) => void
  onSubmitReply: (comment: PRComment, replyBody: string) => Promise<boolean>
}
