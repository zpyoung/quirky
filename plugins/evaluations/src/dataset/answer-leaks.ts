import type { CaseAnswers, ParticipantInputs } from './evaluation-case'
import { isolatedGit } from './participant-repository'

const MIN_LINE = 20

type AnswerText = { name: string; path: string | null; lines: Set<string> }

/** Lines long enough that finding one elsewhere is not a coincidence. */
function tellingLines(text: string): Set<string> {
  return new Set(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length >= MIN_LINE && /\p{L}{3}/u.test(line))
  )
}

function referenceTexts({ reference }: CaseAnswers): AnswerText[] {
  if (!reference) {
    return []
  }
  if (reference.kind === 'files') {
    return reference.files.flatMap(({ path, text }) =>
      text === null ? [] : [{ name: 'reference', path, lines: tellingLines(text) }]
    )
  }
  return reference.patch
    .split(/^diff --git /m)
    .slice(1)
    .map((file) => ({
      name: 'reference',
      path: /^\+\+\+ b\/(.*)$/m.exec(file)?.[1] ?? null,
      lines: tellingLines(
        file
          .split('\n')
          .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
          .map((line) => line.slice(1))
          .join('\n')
      )
    }))
}

/** What only an evaluator may read, by the telling lines of it. */
export function answerTexts(answers: CaseAnswers): AnswerText[] {
  const prose = [
    answers.expected,
    ...answers.defects.flatMap(({ expected, observed }) => [expected, observed]),
    ...(answers.behavior?.expected.map(({ statement }) => statement) ?? [])
  ]
  return [
    ...answers.tests.map(({ path, text }) => ({
      name: 'hidden test',
      path,
      lines: tellingLines(text)
    })),
    ...referenceTexts(answers),
    ...prose.map((text) => ({ name: 'expected behaviour', path: null, lines: tellingLines(text) }))
  ].filter(({ lines }) => lines.size > 0)
}

function leaksInto(answer: AnswerText, found: ReadonlyMap<string, ReadonlySet<string>>) {
  const own = answer.path === null ? undefined : found.get(answer.path)
  // A fix and a test extend files the participant has, so what those hold already gives nothing away.
  const secret = [...answer.lines].filter((line) => !own?.has(line))
  if (secret.length === 0) {
    return answer.name === 'hidden test' && answer.path !== null ? [answer.path] : []
  }
  const enough = Math.max(answer.path === null ? 1 : 2, Math.ceil(secret.length / 2))
  return [...found]
    .filter(([, lines]) => secret.filter((line) => lines.has(line)).length >= enough)
    .map(([path]) => path)
}

/** Places a participant could read an answer: any file of any commit, and the requirements. */
export async function findAnswerLeaks(
  root: string,
  { requirements, environment }: Pick<ParticipantInputs, 'requirements' | 'environment'>,
  answers: CaseAnswers
): Promise<string[]> {
  const texts = answerTexts(answers)
  const wanted = [...new Set(texts.flatMap(({ lines }) => [...lines]))]
  if (wanted.length === 0) {
    return []
  }
  const found = new Map<string, Set<string>>()
  const note = (path: string, text: string) => {
    for (const line of wanted) {
      if (text.includes(line)) {
        found.set(path, (found.get(path) ?? new Set()).add(line))
      }
    }
  }
  note('requirements', `${requirements}\n${environment.notes ?? ''}`)
  const commits = (await isolatedGit(['rev-list', '--all'], { cwd: root })).trim().split('\n')
  for (const commit of commits) {
    const matches = await isolatedGit(['grep', '-I', '-F', '-z', '-f', '-', commit], {
      cwd: root,
      input: `${wanted.join('\n')}\n`,
      accept: [0, 1]
    })
    for (const match of matches.split('\n')) {
      const [name = '', text = ''] = match.split('\0')
      note(name.slice(commit.length + 1), text)
    }
  }
  return [
    ...new Set(
      texts.flatMap((answer) => leaksInto(answer, found).map((path) => `${answer.name}: ${path}`))
    )
  ]
}
