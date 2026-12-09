import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from '@tanstack/react-router'
import { Eye, EyeOff, LayoutDashboard, Megaphone, MessageSquareText, Search, Settings, Store, TriangleAlert, Wallet } from 'lucide-react'
import { useEffect } from 'react'
import { BrandMark, BrandName } from '@/components/Brand'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from '@/components/ui/sidebar'
import { useAttention } from '@/hooks/use-attention'
import { setPrivacy, usePrivacy } from '@/lib/privacy'
import { type ReviewAlert, reviewAlertsQuery, todoReviewsQuery } from '@/lib/queries'
import { useVisibleAlerts } from '@/lib/review-alerts'

/** TanStack marks the link to the current page with aria-current; that is the active item. */
const ACTIVE =
  'aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground'

/**
 * The pages that follow the app chosen in the top bar, roughly in the funnel's order: people
 * see you, visit the store, pay, then review. Reviews comes in its own item, for its badge.
 */
const ANALYTICS: Section[] = [
  { to: '/', label: 'Overview', Icon: LayoutDashboard },
  {
    to: '/social',
    label: 'Social',
    Icon: Megaphone,
    pages: [
      { to: '/social', label: 'Performance' },
      { to: '/social/posts', label: 'Posts' },
    ],
  },
  { to: '/seo', label: 'SEO', Icon: Search },
  { to: '/store', label: 'Store', Icon: Store },
  { to: '/monetisation', label: 'Monetisation', Icon: Wallet },
]

/**
 * A sidebar item. A section with `pages` lists them under it while one of them is open; its own
 * link opens the first.
 */
interface Section {
  to: '/' | '/social' | '/seo' | '/store' | '/monetisation'
  label: string
  Icon: typeof Search
  pages?: { to: '/social' | '/social/posts'; label: string }[]
}

/**
 * The navigation: the pages that follow the chosen app, then Settings and, at the very bottom,
 * privacy mode, kept at hand for a quick screenshot. The theme and signing out are in Settings,
 * feedback in each page's top bar. The app the dashboard shows is chosen in each page's top bar.
 * Collapsed, each item keeps its icon and names itself in a tooltip.
 */
export function AppSidebar() {
  const attention = useAttention()
  const { setOpenMobile } = useSidebar()
  const { pathname } = useLocation()

  // A new page closes the phone menu, whichever way the person got there.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile])

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg" tooltip="Overview of all apps">
              {/* Home: the overview, with the chosen app cleared and the range kept. */}
              <Link to="/" search={(previous) => ({ ...previous, app: undefined })}>
                {/* The button sizes every svg inside it to size-4; the mark is the whole tile. */}
                <BrandMark className="size-8! shrink-0" />
                <BrandName className="truncate text-[16px]" />
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Sections">
              {ANALYTICS.map(({ to, label, Icon, pages }) => {
                const open = pages !== undefined && (pathname === to || pathname.startsWith(`${to}/`))
                return (
                  <SidebarMenuItem key={to}>
                    {/* With its pages open, the page is marked below, not the section. */}
                    <SidebarMenuButton asChild tooltip={label} className={pages ? undefined : ACTIVE}>
                      {/* The app and range in the address come along; see lib/range.ts. */}
                      <Link to={to} activeOptions={{ exact: to === '/', includeSearch: false }}>
                        <Icon />
                        <span>{label}</span>
                      </Link>
                    </SidebarMenuButton>
                    {open && (
                      <SidebarMenuSub aria-label={label}>
                        {pages.map((page) => (
                          <SidebarMenuSubItem key={page.to}>
                            <SidebarMenuSubButton asChild className={ACTIVE} data-active={undefined}>
                              <Link to={page.to} activeOptions={{ exact: true, includeSearch: false }}>
                                <span>{page.label}</span>
                              </Link>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        ))}
                      </SidebarMenuSub>
                    )}
                  </SidebarMenuItem>
                )
              })}
              <ReviewsItem />

            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Settings, at the bottom: what feeds the dashboard, visited less than the pages above.
            The line is as wide as the items, inset the same on both sides; w-full would push it
            off. */}
        <SidebarSeparator className="mx-2 mt-auto opacity-50 data-horizontal:w-auto" />
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Setup">
              <SidebarMenuItem>
                <SidebarMenuButton asChild tooltip="Settings" className={ACTIVE}>
                  {/* Active on every page under it: Apps, Integrations and what is in them. */}
                  <Link to="/settings" activeOptions={{ includeSearch: false }}>
                    <Settings />
                    <span>Settings</span>
                  </Link>
                </SidebarMenuButton>
                {/* New apps and projects found, and integrations that stopped working. */}
                {attention.total > 0 && (
                  <SidebarMenuBadge
                    aria-label={`${attention.total} ${attention.total === 1 ? 'needs' : 'need'} attention`}
                    className="bg-warning-soft text-warning peer-hover/menu-button:text-warning peer-data-active/menu-button:text-warning"
                  >
                    {attention.total > 99 ? '99+' : attention.total}
                  </SidebarMenuBadge>
                )}
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <PrivacyToggle />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

/**
 * Ratings & reviews, with how many reviews are to do across every app, whichever app is chosen,
 * and its Overview, Reviews and Trends under it while one of them is open. A possible review attack
 * adds a warning sign, in the badge or, collapsed, as a dot on the icon, until its banner is
 * dismissed: the stores act on reports made while it is happening.
 */
function ReviewsItem() {
  const { pathname } = useLocation()
  const { data: todo } = useQuery(todoReviewsQuery())
  const alerts = useVisibleAlerts(useQuery(reviewAlertsQuery(undefined)).data?.alerts ?? NO_ALERTS)
  const privacy = usePrivacy()
  const count = todo?.count ?? 0

  const [first] = alerts
  const warning = !first
    ? null
    : alerts.length > 1
      ? `Possible review attacks on ${alerts.length} apps`
      : `${first.level === 'likely' ? 'Possible review attack on' : 'Unusual reviews on'} ${privacy ? 'an app' : first.appName}`
  const todoText = count > 0 ? `${count} ${count === 1 ? 'review' : 'reviews'} to do across all apps` : null
  const label = [warning, todoText].filter(Boolean).join('. ')
  const open = pathname === '/reviews' || pathname.startsWith('/reviews/')

  return (
    <SidebarMenuItem>
      {/* With its pages open, the page is marked below, not the section; as for Social. */}
      <SidebarMenuButton asChild tooltip={label ? `Ratings & reviews: ${label}` : 'Ratings & reviews'}>
        <Link to="/reviews" activeOptions={{ includeSearch: false }} title={label || undefined}>
          <MessageSquareText />
          <span>Ratings & reviews</span>
        </Link>
      </SidebarMenuButton>
      {warning ? (
        <>
          <SidebarMenuBadge
            aria-label={label}
            className="gap-1 bg-warning-soft text-warning peer-hover/menu-button:text-warning peer-data-active/menu-button:text-warning"
          >
            <TriangleAlert aria-hidden="true" className="size-3" />
            {count > 0 && (count > 99 ? '99+' : count)}
          </SidebarMenuBadge>
          {/* The badge hides while the sidebar is collapsed; the dot keeps the warning in view. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full bg-warning ring-2 ring-sidebar group-data-[collapsible=icon]:block"
          />
        </>
      ) : (
        count > 0 && <SidebarMenuBadge aria-label={label}>{count > 99 ? '99+' : count}</SidebarMenuBadge>
      )}
      {open && (
        <SidebarMenuSub aria-label="Ratings & reviews">
          {REVIEW_PAGES.map((page) => (
            <SidebarMenuSubItem key={page.to}>
              <SidebarMenuSubButton asChild className={ACTIVE} data-active={undefined}>
                <Link to={page.to} activeOptions={{ exact: true, includeSearch: false }}>
                  <span>{page.label}</span>
                </Link>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  )
}

const NO_ALERTS: ReviewAlert[] = []

const REVIEW_PAGES = [
  { to: '/reviews', label: 'Overview' },
  { to: '/reviews/inbox', label: 'Reviews' },
  { to: '/reviews/trends', label: 'Trends' },
] as const

/** Blurs app and account names everywhere, for recording or sharing the screen. */
function PrivacyToggle() {
  const on = usePrivacy()
  return (
    <SidebarMenuButton
      tooltip={on ? 'Privacy mode is on: names are blurred' : 'Privacy mode: blur app and account names'}
      aria-pressed={on}
      onClick={() => setPrivacy(!on)}
    >
      {on ? <EyeOff /> : <Eye />}
      <span>Privacy mode</span>
      <span className="ml-auto text-xs text-muted-foreground">{on ? 'On' : 'Off'}</span>
    </SidebarMenuButton>
  )
}
