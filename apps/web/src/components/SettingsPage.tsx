import { Link } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { PageBody, PageHeader, TAB_CLASS, type Crumb } from '@/components/PageHeader'
import { Badge } from '@/components/ui/badge'
import { useAttention } from '@/hooks/use-attention'

/**
 * The frame of every Settings page: the top bar from Settings down, the Settings tabs, then the
 * page's own title. Settings pages show everything at once, so they have no app switcher, and
 * they share one column width so the tabs stay put from page to page.
 */
export function SettingsPage(
  props: Omit<ComponentProps<typeof PageHeader>, 'crumbs' | 'nav' | 'narrow' | 'scoped'> & {
    /** Where the page sits under Settings, such as Apps for an app's page. */
    crumbs?: Crumb[]
    children: ReactNode
  },
) {
  const { crumbs = [], children, ...header } = props
  return (
    <>
      <PageHeader {...header} narrow crumbs={[{ label: 'Settings', to: '/settings' }, ...crumbs]} nav={<SettingsNav />} />
      <PageBody narrow>{children}</PageBody>
    </>
  )
}

/**
 * Apps, Integrations and Members, the first two with how much in them needs the person; then the
 * visitor's own: Account (how they signed in, and signing out) and Preferences (the theme).
 */
function SettingsNav() {
  const { waiting, broken } = useAttention()
  // Five tabs are wider than a phone, so the row scrolls. The padding keeps the active tab's
  // line, which sits over the border below, inside what the scrolling clips.
  return (
    <nav aria-label="Settings" className="-mb-px flex gap-5 overflow-x-auto pb-px [scrollbar-width:none]">
      {/* Active on the pages under each tab too, such as an app or one integration. */}
      <Link to="/settings/apps" activeOptions={{ includeSearch: false }} className={TAB_CLASS}>
        Apps
        <Count value={waiting.length} label="waiting for a decision" />
      </Link>
      <Link to="/settings/integrations" activeOptions={{ includeSearch: false }} className={TAB_CLASS}>
        Integrations
        <Count value={broken.length} label="need attention" />
      </Link>
      <Link to="/settings/members" activeOptions={{ includeSearch: false }} className={TAB_CLASS}>
        Members
      </Link>
      <Link to="/settings/account" activeOptions={{ includeSearch: false }} className={TAB_CLASS}>
        Account
      </Link>
      <Link to="/settings/preferences" activeOptions={{ includeSearch: false }} className={TAB_CLASS}>
        Preferences
      </Link>
    </nav>
  )
}

function Count({ value, label }: { value: number; label: string }) {
  if (value === 0) return null
  return (
    <Badge variant="warning" className="ml-1.5 tabular-nums">
      {value > 99 ? '99+' : value}
      <span className="sr-only"> {label}</span>
    </Badge>
  )
}
