import { describe, expect, it } from 'vitest'
import { callMock, logged, rejectNext, reply, run, stderr, useCli } from './cli-main-fixture'

const APPROVAL = {
  id: 'itm_new',
  kind: 'permission',
  source: { kind: 'terminal-approval' },
  group: 'blocking',
  floor: null,
  title: 'Run deploy --token s3cret',
  command: 'deploy --token s3cret',
  context: 'private context',
  originalText: 'deploy --token s3cret',
  answerOptions: [{ id: 'yes', label: 'Yes, private' }],
  waitStartAt: Date.now()
}

// an ACP agent titles its approval with the command and sends no `command`
const ACP_APPROVAL = {
  id: 'itm_acp',
  kind: 'chat-prompt',
  source: { kind: 'chat-approval' },
  group: 'blocking',
  floor: null,
  title: 'curl -H "Authorization: Bearer s3cret" https://x',
  origin: { agentLabel: 'OpenCode', projectLabel: null },
  waitStartAt: Date.now()
}

const DECISION = {
  id: 'itm_old',
  kind: 'workstream-decision',
  source: { kind: 'plugin-approval' },
  group: 'blocking',
  floor: 'irreversible',
  originalText: 'Ship the release?\nprivate detail',
  origin: { workstreamLabel: 'Release', agentLabel: 'liaison', projectLabel: null },
  waitStartAt: Date.now() - 2 * 60 * 60_000
}

describe('needs-you CLI', () => {
  useCli()

  it('lists what is waiting, oldest first', async () => {
    reply({ hostLabel: 'Studio', items: [APPROVAL, DECISION, ACP_APPROVAL] })

    await run('needs-you list', '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('needsYou.snapshot', {})
    expect(logged()).toBe(
      'itm_old  2h  workstream-decision [irreversible]  Ship the release?  (Release · liaison)\n' +
        'itm_new  now  permission  Permission request  (Permission request)\n' +
        'itm_acp  now  chat-prompt  Chat request  (OpenCode)'
    )
  })

  it('keeps commands, context and answers out of --json', async () => {
    reply({ hostLabel: 'Studio', items: [APPROVAL, DECISION, ACP_APPROVAL] })

    await run('needs-you list --json', '/tmp/api')

    expect(logged()).toContain('itm_new')
    expect(logged()).not.toMatch(/s3cret|private/)
  })

  it('prints a title without its terminal escape sequences', async () => {
    const title = '\u001b]8;;https://x\u0007Ship\u001b]8;;\u0007 \u001b[31mnow\u001b[0m?'
    reply({ hostLabel: 'Studio', items: [{ ...DECISION, title }] })

    await run('needs-you list', '/tmp/api')

    expect(logged()).toBe(
      'itm_old  2h  workstream-decision [irreversible]  Ship now?  (Release · liaison)'
    )
  })

  it('names the version gap on a host without Needs you', async () => {
    rejectNext('method_not_found', 'method_not_found')

    await run('needs-you list', '/tmp/api')

    expect(stderr()).toContain('This host is too old to list what needs you.')
    expect(process.exitCode).toBe(1)
  })
})
