import React from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { LensSpec } from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { PipelineCastField } from './PipelineCastField'
import { SkillCombobox } from './StageEditorSkillCombobox'

function nextLensId(lenses: readonly LensSpec[]): string {
  const used = new Set(lenses.map((lens) => lens.id))
  let index = lenses.length + 1
  while (used.has(`lens-${index}`)) {
    index += 1
  }
  return `lens-${index}`
}

function LensRow({
  index,
  lens,
  availableSkills,
  onChange,
  onRemove
}: {
  index: number
  lens: LensSpec
  availableSkills: readonly string[]
  onChange: (next: LensSpec) => void
  onRemove: () => void
}): React.JSX.Element {
  const position = { n: index + 1 }
  return (
    <div
      data-lens-row={index}
      className="space-y-3 rounded-lg border border-border bg-muted/20 p-3"
    >
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label>{translate('settings.pipelines.lenses.name', 'Lens')}</Label>
          <Input
            aria-label={translate(
              'settings.pipelines.lenses.nameAria',
              'Lens {{n}} name',
              position
            )}
            value={lens.name}
            onChange={(event) => onChange({ ...lens, name: event.target.value })}
          />
        </div>
        <div className="w-20 space-y-1.5">
          <Label>{translate('settings.pipelines.lenses.prefix', 'Prefix')}</Label>
          <Input
            aria-label={translate(
              'settings.pipelines.lenses.prefixAria',
              'Lens {{n}} ID prefix',
              position
            )}
            value={lens.idPrefix}
            onChange={(event) => onChange({ ...lens, idPrefix: event.target.value })}
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate(
            'settings.pipelines.lenses.removeAria',
            'Remove lens {{n}}',
            position
          )}
          onClick={onRemove}
        >
          <span className="inline-flex text-destructive">
            <Trash2 className="size-3.5" />
          </span>
        </Button>
      </div>
      <SkillCombobox
        label={translate('settings.pipelines.lenses.skill', 'Skill')}
        ariaLabel={translate('settings.pipelines.lenses.skillAria', 'Lens {{n}} skill', position)}
        value={lens.skill}
        availableSkills={availableSkills}
        onChange={(skill) => onChange({ ...lens, skill })}
      />
      <div className="space-y-1.5">
        <Label>{translate('settings.pipelines.lenses.prompt', 'Prompt')}</Label>
        <Textarea
          variant="code"
          aria-label={translate(
            'settings.pipelines.lenses.promptAria',
            'Lens {{n}} prompt',
            position
          )}
          rows={2}
          value={lens.prompt ?? ''}
          onChange={(event) =>
            onChange({ ...lens, prompt: event.target.value.length > 0 ? event.target.value : null })
          }
        />
      </div>
      <PipelineCastField
        compact
        label={translate('settings.pipelines.lenses.cast', 'Cast')}
        cast={lens.cast}
        onChange={(cast) => onChange({ ...lens, cast })}
      />
    </div>
  )
}

export function LensListEditor({
  lenses,
  availableSkills,
  onChange
}: {
  lenses: readonly LensSpec[]
  availableSkills: readonly string[]
  onChange: (next: LensSpec[]) => void
}): React.JSX.Element {
  return (
    <div className="space-y-3">
      {lenses.map((lens, index) => (
        <LensRow
          key={lens.id}
          index={index}
          lens={lens}
          availableSkills={availableSkills}
          onChange={(next) => onChange(lenses.map((item, i) => (i === index ? next : item)))}
          onRemove={() => onChange(lenses.filter((_, i) => i !== index))}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() =>
          onChange([
            ...lenses,
            {
              id: nextLensId(lenses),
              name: '',
              skill: null,
              prompt: null,
              cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
              idPrefix: ''
            }
          ])
        }
      >
        <Plus className="size-3" />
        {translate('settings.pipelines.lenses.add', 'Lens')}
      </Button>
    </div>
  )
}
