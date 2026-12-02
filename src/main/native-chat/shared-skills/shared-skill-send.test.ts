import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillLaunch,
  SharedSkillState,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import { translateSharedSkillSend } from './shared-skill-send'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const
const REVIEW_PATH = '/skills/review/SKILL.md'

function entry(
  name: string,
  over: { state?: SharedSkillState; engineName?: string; enginePath?: string } = {}
): SharedSkillViewEntry {
  const file = `/skills/${name}/SKILL.md`
  const skill: SharedSkill = {
    key: `key:${name}`,
    displayName: name,
    frontmatterName: name,
    description: '',
    source: PERSONAL,
    directoryPath: `/skills/${name}`,
    skillFilePath: file,
    copies: [file],
    contentHash: `hash:${name}`,
    shared: true
  }
  return {
    skill,
    state: over.state ?? 'delivered',
    engineName: over.engineName ?? name,
    ...(over.enginePath ? { enginePath: over.enginePath } : {})
  }
}

function launchOf(
  engine: NativeChatSkillEngine,
  entries: SharedSkillViewEntry[],
  deliveryRefused = false
): SharedSkillLaunch {
  return {
    view: { engine, channel: 'claude', entries },
    bundle: null,
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused
  }
}

function message(text: string, skills?: { name: string; path: string }[]): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text },
      { type: 'image-ref', path: '/tmp/a.png' }
    ],
    ...(skills ? { skills } : {})
  }
}

function translate(input: {
  engine: NativeChatSkillEngine
  body: AgentJournalMessageItem
  launch: SharedSkillLaunch | undefined
  engineCommands?: { name: string; kind: 'command' | 'skill' }[] | null
  mustPrependContext?: boolean
}) {
  return translateSharedSkillSend({
    engineCommands: null,
    mustPrependContext: false,
    ...input
  })
}

const REF = { name: 'review', path: REVIEW_PATH }

describe('translateSharedSkillSend', () => {
  it('leaves a body with no picked skills, or no launch, untouched', () => {
    const plain = message('/review please')
    expect(
      translate({ engine: 'claude', body: plain, launch: launchOf('claude', [entry('review')]) })
    ).toEqual({
      body: plain,
      used: []
    })
    const picked = message('/review please', [REF])
    expect(translate({ engine: 'claude', body: picked, launch: undefined })).toEqual({
      body: picked,
      used: []
    })
  })

  it('leaves a ref that is in no view entry as it is', () => {
    const body = message('/other go', [{ name: 'other', path: '/x/SKILL.md' }])
    const result = translate({
      engine: 'claude',
      body,
      launch: launchOf('claude', [entry('review')])
    })
    expect(result.body).toBe(body)
    expect(result.used).toEqual([])
  })

  it('rewrites the leading token to the engine name for Claude and pi', () => {
    const body = message('/review the diff', [REF])
    const claude = translate({
      engine: 'claude',
      body,
      launch: launchOf('claude', [entry('review', { engineName: 'review' })])
    })
    expect(claude.body.blocks[0]).toEqual({ type: 'text', text: '/review the diff' })
    const pi = translate({
      engine: 'pi',
      body,
      launch: launchOf('pi', [entry('review', { engineName: 'skill:review' })])
    })
    expect(pi.body.blocks[0]).toEqual({ type: 'text', text: '/skill:review the diff' })
    expect(pi.body.blocks[1]).toEqual({ type: 'image-ref', path: '/tmp/a.png' })
    expect(pi.used).toEqual([
      { name: 'review', path: REVIEW_PATH, source: PERSONAL, origin: 'picked' }
    ])
  })

  it('never changes the body it was given', () => {
    const body = message('/review the diff', [REF])
    const snapshot = structuredClone(body)
    translate({
      engine: 'pi',
      body,
      launch: launchOf('pi', [entry('review', { engineName: 'skill:review' })])
    })
    expect(body).toEqual(snapshot)
  })

  it('sends Codex $name with the file Codex loaded', () => {
    const body = message('/review the diff', [REF])
    const result = translate({
      engine: 'codex',
      body,
      launch: launchOf('codex', [
        entry('review', { enginePath: '/private/skills/review/SKILL.md' })
      ])
    })
    expect(result.body.blocks[0]).toEqual({ type: 'text', text: '$review the diff' })
    expect(result.body.skills).toEqual([
      { name: 'review', path: '/private/skills/review/SKILL.md' }
    ])
    expect(result.used[0]?.path).toBe('/private/skills/review/SKILL.md')
  })

  it('turns a Codex skill into a pointer when Codex refused the extra roots', () => {
    const result = translate({
      engine: 'codex',
      body: message('/review the diff', [REF]),
      launch: launchOf('codex', [entry('review', { enginePath: REVIEW_PATH })], true)
    })
    expect(result.body.blocks).toEqual([
      { type: 'text', text: 'the diff' },
      expect.objectContaining({ type: 'text', text: expect.stringContaining(REVIEW_PATH) }),
      { type: 'image-ref', path: '/tmp/a.png' }
    ])
    expect(result.body.skills).toBeUndefined()
  })

  it('keeps a native Codex skill as $name even when delivery was refused', () => {
    const result = translate({
      engine: 'codex',
      body: message('/review', [REF]),
      launch: launchOf(
        'codex',
        [entry('review', { state: 'native', enginePath: REVIEW_PATH })],
        true
      )
    })
    expect(result.body.blocks[0]).toEqual({ type: 'text', text: '$review' })
  })

  it('sends a pick-to-use skill as a pointer, dropping an emptied text block', () => {
    const result = translate({
      engine: 'claude',
      body: message('/review', [REF]),
      launch: launchOf('claude', [entry('review', { state: 'pickToUse' })])
    })
    expect(result.body.blocks).toHaveLength(2)
    expect(result.body.blocks[0]).toEqual({
      type: 'text',
      text: `The owner picked the skill "review". Read ${REVIEW_PATH} and follow its instructions for this request.`
    })
  })

  it('uses a pointer instead of the slash form when context will be put ahead of the send', () => {
    const result = translate({
      engine: 'claude',
      body: message('/review the diff', [REF]),
      launch: launchOf('claude', [entry('review')]),
      mustPrependContext: true
    })
    expect(result.body.blocks[0]).toEqual({ type: 'text', text: 'the diff' })
    expect(result.body.blocks[1]).toMatchObject({ type: 'text' })
  })

  it('keeps Codex form under prepended context, since it needs no slash expansion', () => {
    const result = translate({
      engine: 'codex',
      body: message('/review', [REF]),
      launch: launchOf('codex', [entry('review', { enginePath: REVIEW_PATH })]),
      mustPrependContext: true
    })
    expect(result.body.blocks[0]).toEqual({ type: 'text', text: '$review' })
  })

  it('takes the slash form on other engines only when they list the skill', () => {
    const launch = launchOf('opencode', [entry('review')])
    const listed = translate({
      engine: 'opencode',
      body: message('/review now', [REF]),
      launch,
      engineCommands: [{ name: 'review', kind: 'command' }]
    })
    expect(listed.body.blocks[0]).toEqual({ type: 'text', text: '/review now' })
    const unlisted = translate({
      engine: 'opencode',
      body: message('/review now', [REF]),
      launch,
      engineCommands: [{ name: 'compact', kind: 'command' }]
    })
    expect(unlisted.body.blocks[0]).toEqual({ type: 'text', text: 'now' })
    expect(unlisted.body.blocks[1]).toMatchObject({ text: expect.stringContaining(REVIEW_PATH) })
  })

  it('lists each picked skill once in `used`', () => {
    const launch = launchOf('claude', [entry('review'), entry('tidy')])
    const result = translate({
      engine: 'claude',
      body: message('/review and /tidy', [
        REF,
        { name: 'review', path: REVIEW_PATH },
        { name: 'tidy', path: '/skills/tidy/SKILL.md' }
      ]),
      launch
    })
    expect(result.used.map((use) => use.name)).toEqual(['review', 'tidy'])
  })
})
