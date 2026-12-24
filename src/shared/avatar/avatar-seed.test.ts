import { describe, expect, it } from 'vitest'
import { buildAvatarSeed } from './avatar-seed'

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

      expect(seed).toMatch(/file an issue, use the named project or folder's Issues list/)
      expect(seed).toMatch(/Issues list through its installed plugin/)
      expect(seed).not.toContain('quirky.issues')
      expect(seed).toMatch(/project ledger, proposal, Markdown note or avatar inbox item is not/)
      expect(seed).toMatch(/File or find each requested issue before implementation starts/)
      expect(seed).toMatch(/only if it lists the Issues action for the intended project/)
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
