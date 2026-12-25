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
    ['unknown goal', { text: ADAPTIVE_UNKNOWN_GOAL_TEXT }]
  ])('says the same %s on the desktop as in the CLI', (_name, texts) => {
    expect(strings(texts).filter((text) => !desktop.has(text))).toEqual([])
  })
})
