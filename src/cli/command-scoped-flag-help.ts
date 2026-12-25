import { COMPUTER_WAIT_DEFAULT_TIMEOUT_MS } from '../shared/computer-wait-timeout'
import { OBSERVE_FLAG_HELP } from './observe-flag-help'

// Why: the shared --focus line describes terminal create's terminal session.
const FILE_OPEN_FOCUS_HELP =
  "--focus                Bring the user to the file (switches Quirky's window to its worktree)"

const REVIEW_HOST_HELP =
  '--host <host>          The host that owns the worktree: local, ssh:<id>, runtime:<id> or a name from quirky host list'

const VIEW_ID_HELP = '--id <viewId>          Chat view id printed by quirky view open'
const VIEW_REVISION_HELP = {
  id: VIEW_ID_HELP,
  'expected-version': '--expected-version <n> Change the view only if it is still at this version',
  'operation-id':
    '--operation-id <id>    Retry an unconfirmed run by the operationId it printed, without repeating it'
}

/** Per-command flag help, kept out of the shared help chain it would crowd. */
const COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  ...OBSERVE_FLAG_HELP,
  'agent send': {
    id: '--id <session-id>       Quirky session ID from chat list or terminal list',
    text: '--text <message>        Message to send',
    now: '--now                   Steer the current chat turn instead of queueing'
  },
  'agent wait': {
    'request-id': '--request-id <id>       Request ID printed by agent send',
    timeout: '--timeout <seconds>     Wait budget (default 60, maximum 600)'
  },
  'reference add': {
    url: '--url <url-or-jira-key> Full review/issue URL or Jira key; use positionals or repeated --url',
    'reference-site': '--reference-site <id> Jira site for bare keys; see quirky jira connection'
  },
  'reference remove': {
    url: '--url <url>            Full review or issue URL; pass all URLs positionally or all as repeated --url',
    key: '--key <key>            Opaque key from reference list; repeat for several'
  },
  'computer get-app-state': {
    'element-index':
      '--element-index <n>   Read only this element and its descendants, including any the window snapshot cut off',
    query:
      '--query <text>        Show only elements whose line contains this text, with their ancestors'
  },
  'computer launch-app': {
    activate: '--activate            Start the app in front; only when the user asked for it'
  },
  'computer wait': {
    text: '--text <text>          Wait until an element line contains this text',
    enabled:
      '--enabled <text>       Wait until elements containing this text exist and none is disabled',
    'window-title':
      "--window-title <text>  Wait until one of the app's windows has this in its title",
    timeout: `--timeout <ms>         How long to wait before failing with wait_timeout (default ${COMPUTER_WAIT_DEFAULT_TIMEOUT_MS})`
  },
  'reference find': {
    query: '--query <url-or-key>   Full URL or native issue key such as STA-1234',
    repo: '--repo <selector>      Filter by workspace repository membership',
    'include-archived': '--include-archived     Include archived workspaces',
    limit: '--limit <n>            Maximum matching workspaces (default 50)'
  },
  'view guide': {
    example: '--example <name>       Print one complete example spec instead of the guide'
  },
  'view open': {
    title: '--title <text>         Title of the view, over the one in the spec',
    'operation-id': VIEW_REVISION_HELP['operation-id']
  },
  'view update': {
    ...VIEW_REVISION_HELP,
    title: '--title <text>         Title when the view comes from --html or --mermaid'
  },
  'view patch': VIEW_REVISION_HELP,
  'view get': { id: VIEW_ID_HELP },
  'view close': VIEW_REVISION_HELP,
  'view show': {
    view: '--view <id|name>       Saved view from view list; same as the positional',
    id: '--id <viewId>          Chat view to print instead, as view get does'
  },
  'worktree list': {
    view: '--view <id|name>       Only workspaces this saved view matches; see view list'
  },
  'worktree create': {
    branch: '--branch <name>        Git branch name to use instead of the prefixed default',
    reference:
      '--reference <url-or-jira-key> Attach an issue/review URL or Jira key; repeat for several',
    'reference-site': '--reference-site <id> Jira site for bare keys; see quirky jira connection',
    pr: '--pr <number>          Linked GitHub pull request number',
    'gitlab-issue': '--gitlab-issue <number|url> Linked GitLab issue in the source project',
    'gitlab-mr': '--gitlab-mr <number|url> Linked GitLab merge request in the source project'
  },
  'skills get': {
    full: '--full                 Print the full guide with bundled references',
    reference: '--reference <name>     Print one bundled reference by name',
    references: '--references           List the bundled reference names for a topic'
  },
  'environment update': {
    force: '--force                Restart over running terminals instead of deferring the update',
    yes: '--yes                  With --force, accept that uncounted terminals the server runs itself end'
  },
  'environment recover': {
    'accept-changed-state':
      '--accept-changed-state Restore the prelaunch snapshot over state a rejected build changed',
    yes: '--yes                  Confirm discarding what the rejected build changed'
  },
  'environment stop': {
    yes: '--yes                  Confirm stopping the server and unlinking it from this machine'
  },
  'file open': {
    line: '--line <n>             Cursor line (1-based)',
    column: '--column <n>           Cursor column (1-based; requires --line)',
    focus: FILE_OPEN_FOCUS_HELP
  },
  'file diff': {
    focus: FILE_OPEN_FOCUS_HELP
  },
  'file open-changed': {
    focus: FILE_OPEN_FOCUS_HELP
  },
  'skills install': {
    agent: '--agent <names>        Comma-separated install targets; default is detected agents'
  },
  'orchestration send': {
    to: '--to <address>         Recipient: run:<id>, dispatch:<id>, @group, term_..., or quirky_session_id:... (workers default to coordinator)',
    run: '--run <run_id>         Run ID when not inferred from caller or recipient',
    subject: '--subject <text>       Message subject (required)',
    body: '--body <text>          Message body text',
    type: '--type <type>          status (default), dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, question, or heartbeat',
    priority: '--priority <level>     Message priority: normal, high, or urgent',
    'thread-id': '--thread-id <id>       Thread or parent message ID',
    payload:
      '--payload <json>       Raw structured payload JSON (prefer --task-id/--dispatch-id/--outcome)',
    'task-id': '--task-id <id>         Task this message is about',
    'dispatch-id': '--dispatch-id <id>     Dispatch this message is about',
    'dispatch-capability': '--dispatch-capability <token> Dispatch capability token (legacy hosts)',
    outcome: '--outcome <result>     Required with --type worker_done: succeeded or failed',
    'files-modified':
      '--files-modified <csv> Comma-separated files changed, saved in the structured payload',
    'report-path':
      '--report-path <path>   Path of a longer report, saved in the structured payload',
    phase: '--phase <text>         Current phase, saved in the structured payload'
  },
  'worktree set': {
    unread: '--unread               Mark the workspace unread in the sidebar',
    read: '--read                 Mark the workspace read, clearing the unread dot'
  },
  consult: {
    fresh: "--fresh                End the named peers' sessions and start new ones",
    effort: '--effort <effort>      Reasoning effort for the peers this consult starts',
    'chunk-ms': '--chunk-ms <ms>        How long to wait for replies before printing pending'
  },
  'consult wait': {
    id: '--id <consultId>       The consult id the started or pending line printed',
    'chunk-ms': '--chunk-ms <ms>        How long to wait for replies before printing pending'
  },
  'plugin call': {
    project: '--project <key>       Granted project or folder key',
    input: '--input <json>        JSON object matching the tool schema'
  },
  'plugin tools': { project: '--project <key>       Granted project or folder key' },
  'plugin mcp': { project: '--project <key>       Granted project or folder key' },
  'plugin approve': {
    agent: '--agent <id>          Agent id the plugin declares',
    view: '--view <id>           Chat view id the plugin declares',
    extension: '--extension <id>      Agent id whose extension to review',
    module: '--module <id>         Extension module to turn on; repeat for more',
    'allow-untested':
      '--allow-untested      Let modules that only read run on versions Quirky hasn’t tested',
    cards: '--cards <when>        Show reports: text (never), on-request or automatic',
    off: '--off                 Turn the extension off'
  },
  'plugin models': { agent: '--agent <id>          Agent id the plugin declares' },
  'plugin approve-model': {
    agent: '--agent <id>          Agent id the plugin declares',
    model: '--model <id>          The model as provider/model',
    'context-window': '--context-window <n>  Tokens the model reads at most',
    rates: '--rates <dollars>     Per million tokens: input,output[,cache read,cache write]',
    flat: '--flat                Billed at a flat price, so requests are not counted',
    endpoint: '--endpoint <url>      Address of a custom provider',
    protocol: '--protocol <name>     messages or chat, for a custom provider',
    effort: '--effort <effort>     Reasoning effort to offer; repeat for more',
    'max-output': '--max-output <n>      Tokens one answer may have (default 8192)',
    'daily-limit': '--daily-limit <n>     Dollars this agent may spend a day',
    'allow-unattended':
      '--allow-unattended    Let it be called when no person has just asked. Needs a limit unless --flat',
    'no-unattended': '--no-unattended       Take that back'
  },
  'plugin remove-model': {
    agent: '--agent <id>          Agent id the plugin declares',
    model: '--model <id>          The model as provider/model'
  },
  'plugin chat': { file: '--file <path>      Input file in the chat scratch directory' },
  'review show': { host: REVIEW_HOST_HELP },
  'review checks': { host: REVIEW_HOST_HELP },
  'review failures': {
    host: REVIEW_HOST_HELP,
    'max-lines': '--max-lines <n>        Lines kept from each job log (default and maximum 200)'
  },
  'review merge': {
    host: REVIEW_HOST_HELP,
    method: '--method <method>      merge, squash or rebase; omit for the repository default',
    yes: '--yes                  Confirm the merge; without it the command only previews'
  },
  search: {
    query: '--query <text>         Search text; also accepted as the positional argument',
    scope: '--scope <corpus>       conversation (user and assistant turns) or all (default)',
    fresh: '--fresh                Wait up to 5s for the host to reconcile its index first',
    limit: '--limit <n>            Hits per page (default 20, maximum 100)',
    cursor: '--cursor <cursor>      Opaque cursor printed by the previous page of this search',
    agent: '--agent <id>           Restrict to one agent; repeat for several',
    path: '--path <path>          Restrict to an execution-host path; repeat for several',
    since: '--since <iso>          Only sessions updated at or after this ISO 8601 timestamp',
    sort: '--sort <order>         relevance (default) or newest',
    debug: '--debug                Include the planner route the host used',
    'index-status': '--index-status         Report the index instead of searching'
  },
  ports: {
    all: '--all                  List every listener on the workspace host, not just this workspace'
  },
  snapshot: {
    interactive:
      '--interactive          Only interactive elements (buttons, inputs, links); no page text',
    compact: '--compact              Drop empty structural nodes',
    depth: '--depth <n>            Limit the tree to n levels',
    selector: '--selector <css>       Snapshot only the element matching this CSS selector',
    urls: '--urls                 Include link URLs',
    delta: '--delta                Return only what changed since the last --delta snapshot',
    full: '--full                 Return the whole tree and reset the --delta baseline'
  },
  screenshot: {
    'if-changed':
      '--if-changed           Skip saving when the page looks the same as the last capture',
    annotate: '--annotate             Label interactive elements; label [N] is ref @eN'
  },
  exec: {
    command: '--command <text>       agent-browser command and arguments, e.g. "get text @e3"'
  },
  wait: {
    selector: '--selector <sel>       Wait for an element by ref or CSS selector',
    timeout: '--timeout <ms>         How long to wait for the condition, or a plain pause',
    text: '--text <text>          Wait until this text appears on the page',
    url: '--url <pattern>        Wait until the page URL contains this text or matches a glob',
    load: '--load <state>         Wait for load or domcontentloaded (networkidle only on quiet pages)',
    fn: '--fn <js>              Wait until this JavaScript expression is truthy',
    state: '--state <state>        With --selector, wait for hidden or visible'
  },
  download: {
    selector: '--selector <ref>       Element ref or CSS selector of the download link',
    path: '--path <path>          File path to save the download to'
  }
}

export function formatCommandScopedFlagHelp(command: string, flag: string): string | undefined {
  return COMMAND_SCOPED_FLAG_HELP[command]?.[flag]
}
