const PROJECT = '--project <project>    Project name or ID, or folder:<id> for a folder workspace'
const AGENT = '--agent <agent>        Agent the grant is for (default pi)'

export const OBSERVE_FLAG_HELP: Record<string, Record<string, string>> = {
  'observe enable': {
    project: PROJECT,
    agent: AGENT,
    workspace: '--workspace <id>       Collect only in this workspace; repeat for several',
    branch: '--branch <name>        Collect only on this branch; repeat for several',
    'hold-out': '--hold-out <id>        Never collect in this workspace; repeat for several',
    'export-to': '--export-to <store>    Also send to this connected store; repeat for several',
    'max-days': '--max-days <n>         Days to keep events (default 14, maximum 90)',
    'max-mb': '--max-mb <n>           Megabytes to keep (default 32, maximum 512)'
  },
  'observe status': { project: PROJECT },
  'observe history': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)',
    run: '--run <id>             Only events of this run fingerprint',
    cursor: '--cursor <cursor>      Cursor printed by the previous page',
    limit: '--limit <n>            Events per page (default and maximum 256)'
  },
  'observe cost': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)'
  },
  'observe stop': { project: PROJECT, agent: AGENT },
  'observe erase': {
    project: PROJECT,
    agent: AGENT,
    yes: '--yes                  Confirm; without it nothing is deleted'
  },
  'observe retention-list': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)',
    limit: '--limit <n>            Events per page (default and maximum 256)',
    cursor: '--cursor <cursor>      Cursor printed by the previous page'
  },
  'observe retention-inspect': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)',
    session: '--session <chat-id>    Only this chat’s control (default the whole collection)'
  },
  'observe retention-set': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)',
    session: '--session <chat-id>    Only this chat’s control (default the whole collection)',
    branch: '--branch <name>        Branch name or branch handle from retention-list',
    pin: '--pin <output>         An output to protect from eviction; repeat for several',
    deny: '--deny <output>        An output never to recommend retaining; repeat for several',
    revision: '--revision <n>         The revision from retention-inspect this write replaces'
  },
  'observe retention-clear': {
    project: PROJECT,
    agent: AGENT,
    collection: '--collection <id>      A collection from observe status (default the newest)',
    session: '--session <chat-id>    Only this chat’s control (default the whole collection)',
    revision: '--revision <n>         The current revision, from retention-inspect'
  }
}
