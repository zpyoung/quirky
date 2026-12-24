import { describe, expect, it } from 'vitest'
import { buildAvatarSeed } from './avatar-seed'
import { avatarRulesSection, type AvatarVisibleRule } from './avatar-visible-rules'

describe('avatar rule confirmation briefing', () => {
  it('points pending rules to the chat button and requires a fresh status read', () => {
    const rule: AvatarVisibleRule = {
      id: 'digest-rule',
      text: 'Start the digest service the normal way, never with HOME= set in front of the command. Tell any agent that will start or restart it. Proposed after reading the pending questions.',
      kind: 'judgment',
      action: null,
      scope: { kind: 'global', id: null },
      coversKinds: ['ask'],
      source: 'avatar',
      state: 'proposed',
      inForce: false,
      confirmed: false
    }
    const section = avatarRulesSection([rule]).join('\n')
    expect(section).toContain('NOT in force')
    expect(section).toContain('Quirky on the Mac shows a "Make it a rule" button')
    expect(section).toContain('on the phone, use "Confirm" in the avatar\'s Rules screen')
    expect(section).not.toContain('Do not send them to the Rules page')
    expect(section).toContain('Before saying a rule is still proposed, read `avatar.rules`')
    const updated = avatarRulesSection([
      { ...rule, state: 'active', inForce: true, confirmed: true }
    ]).join('\n')
    expect(updated).toContain(rule.text)
    expect(updated).not.toContain('Proposed rules')
  })
})

describe('avatar issue filing briefing', () => {
  it.each(['fresh', 'restart', 'refresh'] as const)(
    'keeps filing in the user-visible list ahead of implementation in a %s session',
    (mode) => {
      const seed = buildAvatarSeed({
        mode,
        rules: [],
        directives: [],
        openItems: [],
        recentLog: [],
        now: 1_800_000_000_000
      })

      expect(seed).toContain('Quirky on the Mac shows a "Make it a rule" button')
      expect(seed).toContain('on the phone, use "Confirm" in the avatar\'s Rules screen')
      expect(seed).not.toContain('Do not send them to the Rules page')
      expect(seed).toContain('only their own click confirms the rule')
      expect(seed).toContain('Before saying a rule is still proposed, read `avatar.rules`')
      expect(seed).toContain('the user may have confirmed it during your turn')
      expect(seed).toMatch(/file an issue, use the named project or folder's Issues list/)
      expect(seed).toMatch(/Issues list through its installed plugin/)
      expect(seed).not.toContain('quirky.issues')
      expect(seed).toMatch(/project ledger, proposal, Markdown note or avatar inbox item is not/)
      expect(seed).toMatch(/File or find each requested issue before implementation starts/)
      expect(seed).toMatch(
        /for the Issues action in the intended project, even when that list comes back cut/
      )
      expect(seed).toMatch(
        /filing-only task.*return the saved issue reference before doing any implementation/
      )
      expect(seed).toMatch(/not.*guess a project key or bypass a refused scope/)
      expect(seed).toMatch(/never say an issue is filed without a successful create\/find receipt/)
      expect(seed).toMatch(
        /every implementation agent the host, exact granted project\/folder key, saved issue ID/
      )
      expect(seed).toMatch(/use that existing issue.*not file another/)
      expect(seed).toMatch(/Give the user the saved issue IDs without waiting for coding or CI/)
      expect(seed).toMatch(/Resolve the user's target.*project\/workspace reads before asking/)
      expect(seed).toMatch(/different issue prefix is not a choice for the user/)
      expect(seed).toMatch(
        /report promptly if the requested feature already exists or the request is blocked/
      )
      expect(seed).toMatch(/Relay that finding at the next wake.*do not wait for the whole batch/)
      expect(seed).toContain(
        'For worktree cleanup, use `worktree.rmBatch` with the exact worktrees'
      )
      expect(seed).toContain('rebuildable files do not need deleting first')
      expect(seed).toContain('Never send an agent to delete files or run `git worktree remove`')
      expect(seed).toContain('keep inspection tasks read-only')
      expect(seed).toMatch(/name an agent by its job or its readable name, never by a term_ handle/)
      expect(seed).toContain('the Claude that built the scroll position, or just a Claude')
      expect(seed).toMatch(/Keep internal routing handles in tool arguments, not in your report/)
      expect(seed).toContain('ask_, itm_, abat_ and arule_ ids and folder paths')
    }
  )
})

describe('avatar answers to a workstream decision', () => {
  it("leaves the workstream's job to the workstream after the user answers its card", () => {
    const seed = buildAvatarSeed({
      mode: 'fresh',
      rules: [],
      directives: [],
      openItems: [],
      recentLog: [],
      now: 1_800_000_000_000
    })

    expect(seed).toMatch(/marked `sourceHasAnswer` already reached the workstream or plugin/)
    expect(seed).toMatch(
      /do not start agents, file issues, or plan reviews or merges for that job yourself unless the user asks you to/
    )
    expect(seed).toMatch(
      /Work the user asks you for, including help with a workstream, is still yours/
    )
  })
})

describe('avatar hand-offs on an existing issue', () => {
  const seed = buildAvatarSeed({
    mode: 'refresh',
    rules: [],
    directives: [],
    openItems: [],
    recentLog: [],
    now: 1_800_000_000_000
  })

  // the agent's own question when the avatar said only "Leave WRK-21 in progress and note this on it"
  it('tells the agent where an existing issue lives, so it doesn\'t ask "If WRK uses a local project plugin, what\'s its key?"', () => {
    expect(seed).toMatch(
      /send an agent to an issue that already exists in Quirky's Issues list, to work on it, read it, add a note or change its status/
    )
    expect(seed).toMatch(
      /give it the host, the exact project\/folder key you read the issue through and the issue ID/
    )
    expect(seed).toMatch(/say it lives in that list.*not GitHub, Linear or Jira/)
    expect(seed).toContain(
      'For an issue in another tracker, name that tracker and give its key or link instead.'
    )
    expect(seed).toContain('Never leave the agent to find the list or ask the user for the key.')
    expect(seed).not.toContain('quirky.issues')
  })

  // the catch-up asked "Do you want WRK5-2 started again?" over a note that began "Blocked: plugins have no way to interrupt an agent."
  it('reads the last note on an unclaimed issue before asking to start it again', () => {
    expect(seed).toMatch(
      /Before offering to start, restart or reassign work on an issue nobody is on, read the issue and its latest comments/
    )
    expect(seed).toMatch(
      /why the last agent stopped, what it found blocked or what is still unproven/
    )
    expect(seed).toMatch(/only then ask whether to start it again/)
  })
})
