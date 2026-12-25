import type { CaseBody } from './case-store'
import type { CaseChange } from './evaluation-case'

export type CaseDocument = {
  id:
    | 'requirements'
    | 'base'
    | 'change'
    | 'expected'
    | 'defects'
    | 'behavior'
    | 'tests'
    | 'reference'
  audience: 'participant' | 'evaluator'
  text: string
}

function fileList(files: readonly { path: string; text: string | null }[]): string {
  return files.map(({ path, text }) => `=== ${path}\n${text ?? '(deleted)'}`).join('\n')
}

function changeDocument(change: CaseChange): string {
  return change.kind === 'patch' ? change.patch : fileList(change.files)
}

/** The whole case as text, so that a reviewer sees everything they admit. */
export function caseDocuments({ participant, answers }: CaseBody): CaseDocument[] {
  const { requirements, base, change, environment } = participant
  const runtime = `${environment.runtime} ${environment.minimumMajor ?? ''}`.trim()
  const documents: CaseDocument[] = [
    {
      id: 'requirements',
      audience: 'participant',
      text: [requirements, `=== ${runtime}`, environment.notes].filter(Boolean).join('\n\n')
    },
    {
      id: 'base',
      audience: 'participant',
      text:
        base.kind === 'files'
          ? fileList(base.files)
          : `repository ${base.repoId}\ncommit ${base.commit}\ntree ${base.tree}`
    }
  ]
  if (change) {
    documents.push({ id: 'change', audience: 'participant', text: changeDocument(change) })
  }
  documents.push({ id: 'expected', audience: 'evaluator', text: answers.expected })
  if (answers.defects.length > 0) {
    documents.push({
      id: 'defects',
      audience: 'evaluator',
      text: JSON.stringify(answers.defects, null, 2)
    })
  }
  if (answers.behavior) {
    documents.push({
      id: 'behavior',
      audience: 'evaluator',
      text: JSON.stringify(answers.behavior, null, 2)
    })
  }
  documents.push({
    id: 'tests',
    audience: 'evaluator',
    text: `${answers.command.join(' ')}\n${fileList(answers.tests)}`
  })
  if (answers.reference) {
    documents.push({
      id: 'reference',
      audience: 'evaluator',
      text: changeDocument(answers.reference)
    })
  }
  return documents
}
