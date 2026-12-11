import { describe, expect, it } from 'vitest'
import { BOT_INSTRUCTIONS_MAX } from './bot-limits'
import {
  BOT_TEMPLATE_PRIOR_INSTRUCTIONS,
  PR_SHEPHERD_READY_QUESTION,
  botTemplate
} from './bot-templates'
import { findBotVerb } from './bot-verbs'

// SC-20 to SC-35 are instruction policy, checked in the dogfood pass; this pins what code can.
describe('the pr-shepherd template', () => {
  const shepherd = botTemplate('pr-shepherd')

  it('carries the fixed READY question word for word', () => {
    expect(PR_SHEPHERD_READY_QUESTION).toBe(
      'Is this PR ready to merge? Reply READY, or NOT READY with a reason.'
    )
    expect(shepherd?.instructions).toContain(`"${PR_SHEPHERD_READY_QUESTION}"`)
  })

  it('merges only through bot_pr_merge, and every verb it names is a bot verb', () => {
    const named = [...(shepherd?.instructions ?? '').matchAll(/`([a-zA-Z_]+[._:]?[a-zA-Z_]*)`/g)]
      .map((match) => match[1])
      .filter((name) => name.startsWith('bot_') || /^[a-zA-Z]+[.:][a-zA-Z]+$/.test(name))
    expect(named).toContain('bot_pr_merge')
    expect(shepherd?.instructions).not.toContain('hostedReview.merge')
    for (const verb of named) {
      expect(findBotVerb(verb), verb).toBeDefined()
    }
  })

  it('wakes on the Pull requests channel and fits the instructions limit', () => {
    expect(shepherd?.channels).toContain('pull-requests')
    expect(shepherd?.instructions.length).toBeLessThanOrEqual(BOT_INSTRUCTIONS_MAX)
  })

  it('keeps the shipped text as a prior version, distinct from the current one', () => {
    const prior = BOT_TEMPLATE_PRIOR_INSTRUCTIONS['pr-shepherd']
    expect(prior[0]?.startsWith('You keep my open pull requests green.')).toBe(true)
    expect(prior).not.toContain(shepherd?.instructions)
  })
})
