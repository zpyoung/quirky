import { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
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

export type FieldProps = { label: string; hint?: string; error?: string }

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children
}: FieldProps & { htmlFor?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label htmlFor={htmlFor}>{label}</Label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
      {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
    </div>
  )
}

export function TextField({
  id,
  value,
  rows,
  placeholder,
  inputMode,
  autoFocus,
  onChange,
  ...field
}: FieldProps & {
  id: string
  value: string
  rows?: number
  placeholder?: string
  inputMode?: 'numeric' | 'decimal'
  autoFocus?: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const control = {
    id,
    value,
    placeholder,
    inputMode,
    autoFocus,
    'aria-invalid': field.error !== undefined
  }
  return (
    <Field htmlFor={id} {...field}>
      {rows ? (
        <Textarea {...control} rows={rows} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input {...control} onChange={(event) => onChange(event.target.value)} />
      )}
    </Field>
  )
}

export function SelectField({
  value,
  options,
  placeholder,
  onChange,
  ...field
}: FieldProps & {
  value: string
  options: readonly { value: string; label: string }[]
  placeholder?: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <Field htmlFor={id} {...field}>
      <Select value={value} disabled={options.length === 0} onValueChange={onChange}>
        <SelectTrigger id={id} size="sm" className="w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

export function CheckboxField({
  id,
  label,
  checked,
  onChange
}: {
  id: string
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      <Label htmlFor={id}>{label}</Label>
    </div>
  )
}
