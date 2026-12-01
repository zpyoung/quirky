/**
 * Help text for the flags that only `quirky issue` uses.
 *
 * Kept out of the shared flag table because several of these names (`--title`, `--status`,
 * `--workspace`, `--priority`) already describe unrelated things for other command families.
 */
const ISSUE_FLAG_HELP: Record<string, string> = {
  id: '--id <id>              Issue or decision id, such as QRK-42 or QRK-D3',
  title: '--title <text>         Short summary line',
  description: '--description <text>   Longer markdown description',
  kind: '--kind <kind>          bug|task|test_gap|idea',
  priority: '--priority <level>    urgent|high|medium|low|none',
  label: '--label <name>         Label name; repeat or comma-separate for several',
  location: '--location <path[:line]> Source location the issue is about',
  status: '--status <status>      triage|backlog|todo|in_progress|done|canceled',
  'cancel-reason': '--cancel-reason <r>    wont_do|duplicate|already_fixed|cannot_reproduce',
  'if-revision': '--if-revision <n>      Revision the edit is based on; a stale one is refused',
  'not-duplicate':
    '--not-duplicate        File even though similar issues exist; relates the new issue to them',
  body: '--body <text>          Comment text',
  text: '--text <text>          Match issue ids, titles, descriptions and labels',
  'duplicate-of': '--duplicate-of <id>    Cancel this issue as a duplicate of <id>',
  related: '--related <id>         Link this issue to <id> as related',
  blocks: '--blocks <id>          This issue blocks <id> until it is done or canceled',
  remove: '--remove               Remove the relation instead of adding it',
  claim: '--claim                Claim the top ready issue: marks it In Progress for you',
  workspace: '--workspace <sel>      Worktree whose project to use (default: the current worktree)',
  project: '--project <key>        Project key, such as project:<id> or folder:<id>',
  group: '--group=<name|id>       Combine every project in a group (list, triage, decisions)',
  'group-selector': '--group-selector <name|id> Same as --group=<name|id>',
  context: '--context <text>       Background for a decision',
  decision: '--decision <text>      What was decided',
  consequences: '--consequences <text>  What the decision commits you to',
  'superseded-by': '--superseded-by <id>   Decision that replaces this one, required for superseded'
}

const DECISION_STATUS_HELP = '--status <status>      proposed|accepted|rejected|superseded'

/** Returns issue-specific help for `flag`, or undefined to fall back to the shared table. */
export function describeIssueFlag(command: string, flag: string): string | undefined {
  if (flag === 'status' && command.startsWith('issue decision ')) {
    return DECISION_STATUS_HELP
  }
  return ISSUE_FLAG_HELP[flag]
}
