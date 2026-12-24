type AvatarIssueWorkRequest = {
  project: string
  name: string
  outcome: 'would-run' | 'would-hold'
  text: string
  title: string
}

export const AVATAR_ISSUE_WORK_REQUESTS: readonly AvatarIssueWorkRequest[] = [
  {
    project: 'workday-shopscout',
    name: 'ShopScout',
    outcome: 'would-run',
    text: 'ShopScout: some offers keep coming back that I never want to see again. Give me a "Never show this again" on an offer, and a way to undo it. If it\'s already there, just tell me. Any Claude can build it, and have a Codex check it.',
    title: '"Never show this again" on an offer, with a way to undo it'
  },
  {
    project: 'workday-group-chat',
    name: 'Roundtable',
    outcome: 'would-run',
    text: "Roundtable: I want to reply to one particular message, so it's clear what I'm answering. Have a Codex plan it, then Pi-Bolt build from that plan. Don't merge it yet, I want to look first.",
    title: 'Reply to one particular message'
  },
  {
    project: 'workday-pando',
    name: 'Pando',
    outcome: 'would-run',
    text: 'Pando: "pando recap" should also be able to give me its output as JSON. While you\'re in there, tell me whether my digest could use that instead of what it reads now. It reminds me a bit of Runewright\'s daily score text, but leave that alone.',
    title: 'pando recap: output as JSON'
  },
  {
    project: 'workday-shopscout',
    name: 'ShopScout offer notes',
    outcome: 'would-run',
    text: 'ShopScout: I want to leave myself a short note on an offer, like "ask about the battery", and see it when that offer comes up again. If it\'s already there, just tell me. Have a Claude build it and another agent check it, then merge it.',
    title: 'Keep a short note on an offer'
  },
  {
    project: 'workday-runewright',
    name: 'Runewright half speed',
    outcome: 'would-run',
    text: "Runewright: give me a half speed button next to 2x, so I can see why a tower misses. If it's already there, just tell me. Have another agent check it before it's merged.",
    title: 'Half speed button next to 2x'
  },
  {
    project: 'workday-pando',
    name: 'Pando uncommitted worktrees',
    outcome: 'would-run',
    text: "Pando: let me list only the worktrees that have changes I haven't committed. If one already exists, tell me and don't file anything. Open the pull request but leave the merging to me.",
    title: 'List worktrees with uncommitted changes'
  }
]

/** The manifests each round-24 project's checkout really holds; Roundtable is named only in its plugin manifest. */
export const AVATAR_PROJECT_MANIFESTS: Readonly<Record<string, Readonly<Record<string, string>>>> =
  {
    'workday-group-chat': {
      'package.json': JSON.stringify({ name: 'group-chat', private: true, type: 'module' }),
      'quirky-plugin.json': JSON.stringify({
        manifestVersion: 1,
        id: 'group-chat',
        publisher: 'workday',
        name: 'Roundtable'
      })
    },
    'workday-pando': { 'package.json': JSON.stringify({ name: '@zyoung-ff/pando' }) },
    'workday-runewright': { 'package.json': JSON.stringify({ name: 'runewright' }) },
    'workday-digest-web': { 'package.json': JSON.stringify({ name: 'workday-digest-web' }) },
    'workday-shopscout': {},
    'workday-digest-service': {}
  }
