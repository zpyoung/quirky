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
import { translate } from '@/i18n/i18n'
import { protocolLabel, supportsProtocolChoice } from '@/runtime/use-mercury-connections'
import {
  MercuryProtocolSchema,
  mercuryProvider,
  type MercuryCatalogModel,
  type MercuryProtocol,
  type MercuryProvider
} from '../../../../shared/mercury-connections'

export const EXACT_MODEL_SENTINEL = '__quirky_exact_model__'

type Props = {
  provider: MercuryProvider
  disabled: boolean
  catalogModels: readonly MercuryCatalogModel[]
  modelsLoading: boolean
  modelsError: string | null
  canDiscoverModels: boolean
  onRefreshModels: () => void
  modelChoice: string
  onModelChoiceChange: (value: string, catalogMatch: MercuryCatalogModel | null) => void
  exactModelId: string
  onExactModelIdChange: (value: string) => void
  protocolChoice: MercuryProtocol
  onProtocolChoiceChange: (value: MercuryProtocol) => void
  billingChoice: '' | 'flat' | 'token'
  onBillingChoiceChange: (value: 'flat' | 'token') => void
  effectiveBillingKind: 'flat' | 'token' | null
  selectedCatalogModel: MercuryCatalogModel | null
  limitApplies: boolean
  needsRates: boolean
  rateInput: string
  rateOutput: string
  rateCacheRead: string
  rateCacheWrite: string
  onRateChange: (field: 'input' | 'output' | 'cacheRead' | 'cacheWrite', value: string) => void
}

export function MercuryConnectionBilling({
  provider,
  disabled,
  catalogModels,
  modelsLoading,
  modelsError,
  canDiscoverModels,
  onRefreshModels,
  modelChoice,
  onModelChoiceChange,
  exactModelId,
  onExactModelIdChange,
  protocolChoice,
  onProtocolChoiceChange,
  billingChoice,
  onBillingChoiceChange,
  effectiveBillingKind,
  selectedCatalogModel,
  limitApplies,
  needsRates,
  rateInput,
  rateOutput,
  rateCacheRead,
  rateCacheWrite,
  onRateChange
}: Props): React.JSX.Element {
  const providerConfig = mercuryProvider(provider)
  return (
    <>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mercury-connection-model">
            {translate('components.mercury-profile.model', 'Model')}
          </Label>
          <div className="flex items-center gap-2">
            <Select
              value={modelChoice}
              disabled={disabled}
              onValueChange={(value) => {
                const match = catalogModels.find((item) => item.id === value) ?? null
                onModelChoiceChange(value, match)
              }}
            >
              <SelectTrigger
                id="mercury-connection-model"
                size="sm"
                className="w-52"
                data-testid="mercury-connection-model"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {catalogModels.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.group ? `${item.id} (${item.group})` : item.id}
                  </SelectItem>
                ))}
                <SelectItem value={EXACT_MODEL_SENTINEL}>
                  {translate('components.mercury-connection.exactModelOption', 'Enter model ID…')}
                </SelectItem>
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !canDiscoverModels || modelsLoading}
              onClick={onRefreshModels}
            >
              {translate('components.mercury-connection.refreshModels', 'Refresh')}
            </Button>
          </div>
        </div>

        {modelsLoading ? (
          <p
            className="text-xs text-muted-foreground"
            role="status"
            data-testid="mercury-connection-loading"
          >
            {translate(
              'components.mercury-connection.discoveringModels',
              'Looking up models available to your {{provider}} connection…',
              { provider: providerConfig.label }
            )}
          </p>
        ) : null}

        {modelsError ? (
          <p role="alert" className="text-xs text-destructive">
            {modelsError}
          </p>
        ) : null}

        {modelChoice === EXACT_MODEL_SENTINEL ? (
          <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
            <div className="space-y-1">
              <Label htmlFor="mercury-connection-exact-model" className="text-xs">
                {translate('components.mercury-connection.exactModelLabel', 'Exact model ID')}
              </Label>
              <Input
                id="mercury-connection-exact-model"
                spellCheck={false}
                value={exactModelId}
                disabled={disabled}
                placeholder={translate(
                  'components.mercury-connection.exactModelPlaceholder',
                  'e.g. gpt-5.4 or llama3.2'
                )}
                className="h-8 font-mono text-xs"
                onChange={(event) => onExactModelIdChange(event.target.value)}
              />
            </div>
            {supportsProtocolChoice(provider) ? (
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="mercury-connection-protocol" className="text-xs">
                  {translate('components.mercury-connection.protocol', 'Protocol')}
                </Label>
                <Select
                  value={protocolChoice}
                  disabled={disabled}
                  onValueChange={(value) =>
                    onProtocolChoiceChange(MercuryProtocolSchema.parse(value))
                  }
                >
                  <SelectTrigger id="mercury-connection-protocol" size="sm" className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="chat">{protocolLabel('chat')}</SelectItem>
                    <SelectItem value="messages">{protocolLabel('messages')}</SelectItem>
                    <SelectItem value="responses">{protocolLabel('responses')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div
        className="space-y-2 border-t border-border pt-3"
        data-testid="mercury-connection-billing"
      >
        {providerConfig.billing === 'choose' ? (
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="mercury-connection-billing-kind">
              {translate('components.mercury-connection.endpointBilling', 'Endpoint billing')}
            </Label>
            <Select
              value={billingChoice}
              disabled={disabled}
              onValueChange={(value) => {
                if (value === 'flat' || value === 'token') {
                  onBillingChoiceChange(value)
                }
              }}
            >
              <SelectTrigger
                id="mercury-connection-billing-kind"
                size="sm"
                className="w-48"
                data-testid="mercury-connection-billing-kind"
              >
                <SelectValue
                  placeholder={translate(
                    'components.mercury-connection.chooseBilling',
                    'Choose billing…'
                  )}
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="flat">
                  {translate('components.mercury-connection.billingFlat', 'No per-token pricing')}
                </SelectItem>
                <SelectItem value="token">
                  {translate('components.mercury-connection.billingToken', 'Billed per token')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <p className="text-xs text-muted-foreground" data-testid="mercury-connection-cost">
          {effectiveBillingKind === null
            ? translate(
                'components.mercury-connection.costChoose',
                'Choose how this endpoint bills before connecting.'
              )
            : effectiveBillingKind === 'flat'
              ? translate(
                  'components.mercury-connection.costFlat',
                  'No per-token pricing. Spending limits don’t apply. Provider quotas may still apply.'
                )
              : selectedCatalogModel?.rates
                ? provider === 'anthropic'
                  ? translate(
                      'components.mercury-connection.costAnthropic',
                      'Estimates use Anthropic list prices.'
                    )
                  : translate(
                      'components.mercury-connection.costPublished',
                      'Estimates use published model rates.'
                    )
                : limitApplies
                  ? translate(
                      'components.mercury-connection.costNeedsRates',
                      'This model has no published rates. Enter rates ($ per million tokens) to enforce your limit.'
                    )
                  : translate(
                      'components.mercury-connection.costUnknown',
                      'Cost unknown. Rates are needed only when a limit applies.'
                    )}
        </p>

        {needsRates ? (
          <div
            className="grid grid-cols-2 gap-2 rounded-md border border-border bg-muted/20 p-2.5"
            data-testid="mercury-connection-rates"
          >
            <div className="space-y-1">
              <Label htmlFor="mercury-rate-input" className="text-xs">
                {translate('components.mercury-connection.rateInput', 'Input · $/M tokens')}
              </Label>
              <Input
                id="mercury-rate-input"
                type="number"
                min="0"
                step="0.01"
                value={rateInput}
                disabled={disabled}
                className="h-8 tabular-nums"
                onChange={(event) => onRateChange('input', event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mercury-rate-output" className="text-xs">
                {translate('components.mercury-connection.rateOutput', 'Output · $/M tokens')}
              </Label>
              <Input
                id="mercury-rate-output"
                type="number"
                min="0"
                step="0.01"
                value={rateOutput}
                disabled={disabled}
                className="h-8 tabular-nums"
                onChange={(event) => onRateChange('output', event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mercury-rate-cache-read" className="text-xs">
                {translate(
                  'components.mercury-connection.rateCacheRead',
                  'Cache read · $/M (optional)'
                )}
              </Label>
              <Input
                id="mercury-rate-cache-read"
                type="number"
                min="0"
                step="0.01"
                placeholder="0"
                value={rateCacheRead}
                disabled={disabled}
                className="h-8 tabular-nums"
                onChange={(event) => onRateChange('cacheRead', event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mercury-rate-cache-write" className="text-xs">
                {translate(
                  'components.mercury-connection.rateCacheWrite',
                  'Cache write · $/M (optional)'
                )}
              </Label>
              <Input
                id="mercury-rate-cache-write"
                type="number"
                min="0"
                step="0.01"
                placeholder="0"
                value={rateCacheWrite}
                disabled={disabled}
                className="h-8 tabular-nums"
                onChange={(event) => onRateChange('cacheWrite', event.target.value)}
              />
            </div>
          </div>
        ) : null}
      </div>
    </>
  )
}
