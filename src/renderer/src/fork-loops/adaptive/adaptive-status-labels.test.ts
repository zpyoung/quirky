import { describe, expect, it } from 'vitest'
import {
  ADAPTIVE_BEST_EFFORT_TEXT,
  ADAPTIVE_CHECK_TEXT,
  ADAPTIVE_NEXT_STEP_TEXT,
  ADAPTIVE_PAUSE_DETAIL_TEXT,
  ADAPTIVE_PROGRESS_TEXT,
  ADAPTIVE_STATUS_TEXT,
  ADAPTIVE_UNKNOWN_GOAL_TEXT,
  ALLOCATION_ADVICE_TEXT,
  ALLOCATION_RULE_TEXT
} from '../../../../shared/fork-loops/adaptive-loop-text'
import { LOOP_UNAVAILABLE_ACTION_TEXT } from '../../../../shared/fork-loops/loop-action-availability'
import { LOOP_CHANGE_DETAIL_TEXT } from '../../../../shared/fork-loops/loop-agent-change-detail'
import { AGENT_PLAN_SETUP_PROBLEM_TEXT } from '../../../../shared/fork-loops/loop-agent-plan-setup'
import { LOOP_BUDGET_SETUP_PROBLEM_TEXT } from '../../../../shared/fork-loops/loop-budget-setup'
import { loopReasonText, withReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import {
  LOOP_RECOVERY_UNSUPPORTED_TEXT,
  LOOP_WAIT_TEXT
} from '../../../../shared/fork-loops/loop-recovery-text'
import { PAUSE_LABEL_TEXT } from '../../../../shared/fork-loops/pause-reason-text'
import { loopReasonLabel } from './loop-reason-label'
import en from '../locales/en.json'

function strings(value: unknown): string[] {
  return typeof value === 'string'
    ? [value]
    : typeof value === 'object' && value !== null
      ? Object.values(value).flatMap(strings)
      : []
}

describe('adaptive loop strings', () => {
  const { adaptive, setup } = en.fork.loops
  // the CLI names the same controls, but has nothing to look their labels up in
  const labels: Record<string, string> = {
    setting: setup.noProgress,
    level: adaptive.agents.level.otherAgents,
    agent: '{agent}'
  }
  const desktop = new Set(
    strings(en.fork.loops).flatMap((text) => [
      text,
      text.replace(/\{\{(\w+)\}\}/g, (all, name: string) => labels[name] ?? all)
    ])
  )

  it.each([
    'mandatory_failed:Greeting',
    'mandatory_unknown:Greeting',
    'constraint_failed:lint',
    'constraint_unknown:lint',
    'scored_below_minimum',
    'scored_minimum_unknown',
    'malformed_rubric',
    'evidence_missing:text:not_found',
    'evidence_missing:diff:too_large',
    'rubric-unsupported:screenshots',
    'assessor-failed',
    'assessor-aborted',
    'assessor-unparseable',
    'assessor-missed-pictures',
    'assessors_disagree',
    'assessor_unsure',
    'not_judged',
    'quote_not_found',
    'requirements-missing',
    'versions-not-kept',
    'candidate_failed_requirements',
    'candidate_not_verified',
    'incumbent_failed_requirements',
    'incumbent_not_verified',
    'workspace-unreadable',
    'judgment-not-saved',
    'person_needed:evidence_missing:text:too_large',
    'person_needed:assessors_disagree',
    'budget-refused: limit-reached',
    'budget-refused: resets-limit',
    'budget-refused: concurrency-limit',
    'budget-refused: allowance-closed',
    'budget-refused: paused',
    'budget-refused: unbounded',
    'budget-refused: cap-cost'
  ])('says the same for the code %s on the desktop as in the CLI', (code) => {
    const text = withReasonText(code, loopReasonLabel)
    expect(text).toBe(withReasonText(code, loopReasonText))
    // a sentence of its own, not the code spelled out
    expect(text).toMatch(/^[A-Z].*(?:\.|reached)$/)
  })

  it.each([
    ['status', ADAPTIVE_STATUS_TEXT],
    ['best effort', ADAPTIVE_BEST_EFFORT_TEXT],
    ['progress', ADAPTIVE_PROGRESS_TEXT],
    ['check result', ADAPTIVE_CHECK_TEXT],
    ['next step', ADAPTIVE_NEXT_STEP_TEXT],
    ['pause detail', ADAPTIVE_PAUSE_DETAIL_TEXT],
    ['unavailable action', LOOP_UNAVAILABLE_ACTION_TEXT],
    ['recommendation', { ...ALLOCATION_ADVICE_TEXT, ...ALLOCATION_RULE_TEXT }],
    ['limit problem', LOOP_BUDGET_SETUP_PROBLEM_TEXT],
    ['agent plan problem', AGENT_PLAN_SETUP_PROBLEM_TEXT],
    ['agent change detail', LOOP_CHANGE_DETAIL_TEXT],
    ['pause reason', PAUSE_LABEL_TEXT],
    ['wait', { ...LOOP_WAIT_TEXT, text: LOOP_RECOVERY_UNSUPPORTED_TEXT }],
    ['unknown goal', { text: ADAPTIVE_UNKNOWN_GOAL_TEXT }]
  ])('says the same %s on the desktop as in the CLI', (_name, texts) => {
    expect(strings(texts).filter((text) => !desktop.has(text))).toEqual([])
  })
})
