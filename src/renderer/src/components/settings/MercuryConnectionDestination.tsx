import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import {
  MERCURY_PROVIDER_GROUPS,
  defaultEndpointForProvider,
  isSameMercuryDestination
} from '@/runtime/use-mercury-connections'
import {
  MercuryProviderSchema,
  mercuryProvider,
  type MercuryConnection,
  type MercuryConnectionSettings,
  type MercuryDestination,
  type MercuryProvider
} from '../../../../shared/mercury-connections'

function groupLabel(kind: 'key' | 'account' | 'endpoint'): string {
  switch (kind) {
    case 'key':
      return translate('components.mercury-connection.groupKeys', 'API keys')
    case 'account':
      return translate('components.mercury-connection.groupAccounts', 'Accounts')
    case 'endpoint':
      return translate('components.mercury-connection.groupEndpoints', 'Endpoints')
  }
}

function savedBadgeLabel(entry: MercuryConnection): string {
  const provider = mercuryProvider(entry.provider)
  if (provider.kind === 'account' && entry.accountId) {
    return `${provider.label} · ${entry.accountId}`
  }
  if (provider.kind === 'endpoint' && entry.endpoint) {
    return `${provider.label} · ${entry.endpoint}`
  }
  return `${provider.label} · ${entry.model}`
}

type Props = {
  connection: MercuryConnectionSettings
  destination: MercuryDestination | null
  provider: MercuryProvider
  endpoint: string
  group: string
  disabled: boolean
  onSelectSaved: (entry: MercuryConnection) => void
  onProviderChange: (provider: MercuryProvider) => void
  onEndpointChange: (endpoint: string) => void
  onGroupChange: (group: string) => void
}

export function MercuryConnectionDestination({
  connection,
  destination,
  provider,
  endpoint,
  group,
  disabled,
  onSelectSaved,
  onProviderChange,
  onEndpointChange,
  onGroupChange
}: Props): React.JSX.Element {
  const providerConfig = mercuryProvider(provider)
  return (
    <>
      {connection.saved.length > 0 ? (
        <div className="space-y-1.5" data-testid="mercury-connection-saved">
          <Label className="text-xs">
            {translate('components.mercury-connection.savedIdentities', 'Saved connections')}
          </Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {connection.saved.map((entry: MercuryConnection) => {
              const selected = destination ? isSameMercuryDestination(entry, destination) : false
              return (
                <Button
                  key={`${entry.provider}:${entry.accountId ?? ''}:${entry.endpoint ?? ''}:${entry.group ?? ''}`}
                  size="xs"
                  variant={selected ? 'secondary' : 'outline'}
                  data-current={selected ? 'true' : undefined}
                  disabled={disabled}
                  onClick={() => onSelectSaved(entry)}
                >
                  {savedBadgeLabel(entry)}
                </Button>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="mercury-connection-provider">
          {translate('components.mercury-connection.provider', 'Provider')}
        </Label>
        <Select
          value={provider}
          disabled={disabled}
          onValueChange={(value) => onProviderChange(MercuryProviderSchema.parse(value))}
        >
          <SelectTrigger
            id="mercury-connection-provider"
            size="sm"
            className="w-52"
            data-testid="mercury-connection-provider"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MERCURY_PROVIDER_GROUPS.map((grp) => (
              <SelectGroup key={grp.kind}>
                <SelectLabel>{groupLabel(grp.kind)}</SelectLabel>
                {grp.providers.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>

      {providerConfig.kind === 'endpoint' ? (
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="mercury-connection-endpoint">
              {translate('components.mercury-connection.endpoint', 'Endpoint on this host')}
            </Label>
            <Input
              id="mercury-connection-endpoint"
              type="url"
              spellCheck={false}
              value={endpoint}
              disabled={disabled}
              placeholder={defaultEndpointForProvider(provider)}
              className="h-8 font-mono text-xs"
              onChange={(event) => onEndpointChange(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-connection.endpointHint',
                'Changing the URL requires a new billing declaration and never reuses a previous key.'
              )}
            </p>
          </div>
          {provider === 'cliproxyapi' ? (
            <div className="space-y-1">
              <Label htmlFor="mercury-connection-group">
                {translate('components.mercury-connection.group', 'Proxy group (optional)')}
              </Label>
              <Input
                id="mercury-connection-group"
                spellCheck={false}
                value={group}
                disabled={disabled}
                placeholder={translate('components.mercury-connection.groupPlaceholder', 'Default')}
                className="h-8"
                onChange={(event) => onGroupChange(event.target.value)}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
