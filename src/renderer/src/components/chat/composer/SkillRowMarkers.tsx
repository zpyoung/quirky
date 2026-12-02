import { TriangleAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { SharedSkillSource } from '../../../../../shared/native-chat-shared-skills'

/** The tags on a skill row: where it comes from, and what the owner should know before picking it. */
export function SkillRowMarkers({
  source,
  clash,
  pickToUse
}: {
  source: SharedSkillSource
  clash: { paths: string[] } | undefined
  pickToUse: boolean
}): React.JSX.Element {
  return (
    <>
      <Badge variant="secondary" data-skill-marker="source">
        {source.label}
      </Badge>
      {clash ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" data-skill-marker="clash">
              <TriangleAlert className="text-status-warning" aria-hidden="true" />
              {translate(
                'components.chat.composer.skillClashMarker',
                "{{count}} copies · this engine's runs",
                { count: clash.paths.length }
              )}
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-96 text-left">
            <p>
              {translate(
                'components.chat.composer.skillClashPaths',
                'Different skills share this name:'
              )}
            </p>
            {clash.paths.map((path) => (
              <p key={path} className="font-mono break-all">
                {path}
              </p>
            ))}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {pickToUse ? (
        <Badge variant="outline" data-skill-marker="pick-to-use">
          {translate('components.chat.composer.skillPickToUse', 'pick to use')}
        </Badge>
      ) : null}
    </>
  )
}
