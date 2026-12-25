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
  }
}
