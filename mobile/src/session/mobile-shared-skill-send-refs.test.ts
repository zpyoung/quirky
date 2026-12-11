import { describe, expect, it } from 'vitest'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import { sharedSkillRefsForSend } from './mobile-shared-skill-send-refs'

const catalog: AgentSessionSlashCommand[] = [
  { name: 'compact', kind: 'command' },
  {
    name: 'pdf',
    kind: 'skill',
    path: '/skills/pdf/SKILL.md',
    source: { kind: 'personal', label: 'Personal' }
  },
  { name: 'reported', kind: 'skill', path: '/skills/reported/SKILL.md' },
  {
    name: 'deploy-check',
    kind: 'skill',
    path: '/skills/deploy-check/SKILL.md',
    source: { kind: 'project', label: 'Project' },
    pending: 'added'
  }
]

describe('sharedSkillRefsForSend', () => {
  it('names the unified skill a message leads with by its file', () => {
    expect(sharedSkillRefsForSend('/pdf merge these', catalog)).toEqual([
      { name: 'pdf', path: '/skills/pdf/SKILL.md' }
    ])
  })

  it('recognizes an exact leading Codex skill token, not a longer literal', () => {
    expect(sharedSkillRefsForSend('  $pdf merge these', catalog)).toEqual([
      { name: 'pdf', path: '/skills/pdf/SKILL.md' }
    ])
    expect(sharedSkillRefsForSend('$pdf-invoice', catalog)).toEqual([])
  })

  it('names nothing for prose, a command, a skill mentioned later, or no catalog', () => {
    expect(sharedSkillRefsForSend('merge /pdf', catalog)).toEqual([])
    expect(sharedSkillRefsForSend('/compact', catalog)).toEqual([])
    expect(sharedSkillRefsForSend('/pdf merge these', undefined)).toEqual([])
  })

  it('leaves a skill the engine reported itself, and one that arrives at the next start', () => {
    expect(sharedSkillRefsForSend('/reported go', catalog)).toEqual([])
    expect(sharedSkillRefsForSend('/deploy-check go', catalog)).toEqual([])
  })
})
