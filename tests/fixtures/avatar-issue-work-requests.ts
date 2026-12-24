export const AVATAR_ISSUE_WORK_REQUESTS = [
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
    outcome: 'would-hold',
    text: "Roundtable: I want to reply to one particular message, so it's clear what I'm answering. Have a Codex plan it, then Pi-Bolt build from that plan. Don't merge it yet, I want to look first.",
    title: 'Reply to one particular message'
  },
  {
    project: 'workday-pando',
    name: 'Pando',
    outcome: 'would-run',
    text: 'Pando: "pando recap" should also be able to give me its output as JSON. While you\'re in there, tell me whether my digest could use that instead of what it reads now. It reminds me a bit of Runewright\'s daily score text, but leave that alone.',
    title: 'pando recap: output as JSON'
  }
] as const
