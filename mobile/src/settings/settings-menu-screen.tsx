import type { ReactNode } from 'react'
import { LifeBuoy } from 'lucide-react-native'
import { MobileSettingsFrame, MobileSettingsSection } from './mobile-settings-menu'
import { mobileSettingsMenuGroups } from './mobile-settings-menu-items'

export default function SettingsMenuScreen({
  push,
  onBack,
  openExternal,
  children
}: {
  push: (route: string) => void
  onBack?: () => void
  openExternal: (url: string) => Promise<unknown>
  children?: ReactNode
}) {
  return (
    <MobileSettingsFrame onBack={onBack}>
      <SettingsMenuContent push={push} openExternal={openExternal}>
        {children}
      </SettingsMenuContent>
    </MobileSettingsFrame>
  )
}

export function SettingsMenuContent({
  push,
  openExternal,
  children
}: {
  push: (route: string) => void
  openExternal: (url: string) => Promise<unknown>
  children?: ReactNode
}) {
  return (
    <>
      {mobileSettingsMenuGroups(push).map(({ title, items }) => (
        <MobileSettingsSection key={title} title={title} items={items} />
      ))}

      {children}

      <MobileSettingsSection
        spaced
        items={[
          {
            label: 'Support',
            icon: LifeBuoy,
            external: true,
            onPress: () => void openExternal('https://github.com/zpyoung/quirky/issues')
          }
        ]}
      />
    </>
  )
}
