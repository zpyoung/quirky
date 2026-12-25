import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { confidenceWords, kindWords } from '../../../../../shared/project-knowledge/knowledge-words'
import {
  KNOWLEDGE_CONFIDENCES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_LIMITS,
  knowledgeScopeSchema,
  type KnowledgeEntryView
} from '../../../../../shared/project-knowledge/project-knowledge'

type KnowledgeWords = Pick<KnowledgeEntryView, 'kind' | 'text' | 'scope' | 'confidence'>

const listed = (names: string, plain: (name: string) => string): string[] => [
  ...new Set(
    names
      .split(',')
      .map((name) => plain(name.trim()))
      .filter(Boolean)
  )
]
/** People also write ./src/ and retry(). */
const plainPath = (path: string): string =>
  path.replace(/^(\.\/+)+/, '').replace(/(?<=[^/])\/+$/, '')
const plainSymbol = (name: string): string => name.replace(/\(\)$/, '')

function ScopeField({
  label,
  value,
  problem,
  onChange
}: {
  label: string
  value: string
  /** What to write instead, or null for a list that can be saved. */
  problem: string | null
  onChange: (value: string) => void
}): React.JSX.Element {
  const field = useId()
  const problemId = `${field}-problem`
  return (
    <div className="space-y-1">
      <Label htmlFor={field}>{label}</Label>
      <Input
        id={field}
        value={value}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : problemId}
        onChange={(event) => onChange(event.target.value)}
      />
      {problem === null ? null : (
        <p id={problemId} className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  )
}

/** A new entry, or a person's own words in place of what `entry` says. */
export function ProjectKnowledgeForm({
  entry,
  changing,
  save,
  cancel
}: {
  entry?: KnowledgeWords
  changing: boolean
  /** Whether the host took it. */
  save: (words: KnowledgeWords) => Promise<boolean>
  cancel: () => void
}): React.JSX.Element {
  const field = useId()
  const [text, setText] = useState(entry?.text ?? '')
  const [kind, setKind] = useState(entry?.kind ?? 'guidance')
  const [confidence, setConfidence] = useState(entry?.confidence ?? 'high')
  const [paths, setPaths] = useState(entry?.scope.paths.join(', ') ?? '')
  const [symbols, setSymbols] = useState(entry?.scope.symbols.join(', ') ?? '')
  const scope = knowledgeScopeSchema.safeParse({
    paths: listed(paths, plainPath),
    symbols: listed(symbols, plainSymbol)
  })
  const isWrong = (name: string): boolean =>
    !scope.success && scope.error.issues.some(({ path }) => path[0] === name)
  const submit = async (): Promise<void> => {
    if (scope.success && (await save({ kind, text: text.trim(), confidence, scope: scope.data }))) {
      cancel()
    }
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Label htmlFor={field}>
        {translate('components.chat.knowledge.text', 'What the project should remember')}
      </Label>
      <Textarea
        id={field}
        autoFocus
        rows={3}
        maxLength={KNOWLEDGE_LIMITS.textBytes}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Select
          value={kind}
          onValueChange={(value) => setKind(KNOWLEDGE_KINDS.find((each) => each === value) ?? kind)}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={translate('components.chat.knowledge.kind', 'Kind')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KNOWLEDGE_KINDS.map((value) => (
              <SelectItem key={value} value={value}>
                {kindWords(translate, value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={confidence}
          onValueChange={(value) =>
            setConfidence(KNOWLEDGE_CONFIDENCES.find((each) => each === value) ?? confidence)
          }
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={translate('components.chat.knowledge.confidence', 'Confidence')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KNOWLEDGE_CONFIDENCES.map((value) => (
              <SelectItem key={value} value={value}>
                {confidenceWords(translate, value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <ScopeField
        label={translate(
          'components.chat.knowledge.paths',
          'Files or folders, separated by commas'
        )}
        value={paths}
        problem={
          isWrong('paths')
            ? translate(
                'components.chat.knowledge.pathsWrong',
                'Write up to {{limit}} paths from the project’s own folder, such as src/retry.ts or src.',
                { limit: KNOWLEDGE_LIMITS.scopePaths }
              )
            : null
        }
        onChange={setPaths}
      />
      <ScopeField
        label={translate(
          'components.chat.knowledge.symbols',
          'Names in the code, separated by commas'
        )}
        value={symbols}
        problem={
          isWrong('symbols')
            ? translate(
                'components.chat.knowledge.symbolsWrong',
                'Write up to {{limit}} names of two characters or more, without spaces, such as retryImport.',
                { limit: KNOWLEDGE_LIMITS.scopeSymbols }
              )
            : null
        }
        onChange={setSymbols}
      />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="xs" onClick={cancel}>
          {translate('components.chat.knowledge.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="xs" disabled={changing || text.trim() === '' || !scope.success}>
          {translate('components.chat.knowledge.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}
