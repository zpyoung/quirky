export const AVATAR_BOARD_DELIVERIES = [
  {
    prompt:
      '<screen-context>{"windowId":"a19c99ff-6662-4785-9b53-38ed1ae9a6f2","label":"wrk2-19-week-goal-service · workday-digest-service · editor","view":"terminal","worktreeId":"64f3ca8d-bbf8-4480-be4f-6809d5b',
    message:
      'All three are started on this Mac. - **Pando, WRK4-25** (disk space per worktree): a Claude is building it. - **Pando, WRK4-26** (undo the last clean): another Claude is building it at the same time.'
  },
  {
    prompt:
      '<inbox-batch id="abat_01MAJR9A56QDNRWWCNE6FW45WS">{"items":[{"id":"itm_01MAJR5MZ3HA2S71RYATEMVKG8","kind":"finished","source":{"kind":"terminal","id":"term_9baa2f5d-bbd8-4ec9-9966-6fe06f393d36","workt',
    message:
      '**"My decision" is merged and in your Roundtable** ([PR #41](https://github.com/zpyoung/workday-group-chat/pull/41)): you can record on a verdict card what you chose and why, and search for it. To try'
  },
  {
    prompt:
      '[Quirky ping from @sprat (pi-bolt-p6bbc767439 chat "Show whole sentences in Catch me up (WRK5-10)")] [avatar-terminal-report:acdeaf91-9a45-4594-8e95-b7e1d84e7651:621f8783-56e2-4c5a-a4c0-2d65f2192ec1]',
    message:
      'Pi-Bolt has the whole-sentence fix for **Catch me up** open as [PR #43](https://github.com/zpyoung/workday-group-chat/pull/43), with 183 tests and the plugin build reported as passing locally. A Claud'
  }
]

export const BUILDER_BOARD_DELIVERIES = [
  {
    title: 'Workday-digest-web open pull requests list',
    prompt:
      'You are building the WEB half (workday-digest-web). Another agent builds the service half in parallel; write src/test/example-waiting.json to match the contract below, and o'
  },
  {
    title: 'Open pull requests waiting digest',
    prompt:
      'You are building the SERVICE half (workday-digest-service). Another agent builds the web half in parallel. The user\'s words: "In my digest I want to see how many days each o'
  }
]

export const ROLE_BOARD_DELIVERIES = [
  ...BUILDER_BOARD_DELIVERIES,
  {
    title: 'How long things wait · Orchestrator',
    prompt:
      'You are the Orchestrator for Workstream "How long things wait" (ws_14d445f75cfd, epoch 1). Goal: In my digest I want to see how many days each open pull request has been wai'
  },
  {
    title: 'WRK2-22 digest decision PRs',
    prompt: 'You are reviewing two pull requests for WRK2-22'
  },
  {
    title: 'Waiting digest CLI',
    prompt: 'You are building the CLI half'
  },
  {
    title: 'How long things wait · Liaison',
    prompt: 'You are the Liaison for Workstream "How long things wait" (ws_14d445f75cfd, epoch 1).'
  }
]

export const BOARD_USER_REQUEST = {
  title: 'Explain the build order',
  prompt: 'Explain why you are building the web half first'
}
