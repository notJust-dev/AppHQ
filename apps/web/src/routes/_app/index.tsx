import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { ArrowRight, FlaskConical, Images, Inbox, LayoutDashboard, Settings, X } from 'lucide-react'
import { toast } from 'sonner'
import { useState } from 'react'
import { AppOverview } from '@/components/AppOverview'
import { AppsTable } from '@/components/AppsTable'
import { FunnelBand } from '@/components/FunnelBand'
import { GroupingSwitch } from '@/components/GroupingSwitch'
import { PageBody, PageHeader } from '@/components/PageHeader'
import { Panel } from '@/components/Panel'
import { RangePicker } from '@/components/RangePicker'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { loadDemoDataFn, removeDemoDataFn } from '@/fns/settings'
import { useAttention } from '@/hooks/use-attention'
import { foundLine } from '@/lib/attention'
import { formatDay } from '@/lib/format'
import { appsQuery, flowQuery, overviewQuery, postsQuery, recapQuery, reportingOf, timelineQuery } from '@/lib/queries'
import { bannerMonth, monthLong, offeredCards } from '@/lib/recap'
import { dismissRecapBanner, useRecapBannerDismissed } from '@/lib/recap-banner'
import { dayCount, rangeToDates, type Dates } from '@/lib/range'
import { useSite } from '@/lib/site'

/**
 * Overview: every app's funnel side by side, or one app's numbers when the top bar has an app
 * chosen. Both follow the range.
 */
export const Route = createFileRoute('/_app/')({
  loaderDeps: ({ search }) => ({ dates: rangeToDates(search), app: search.app }),
  // Without dashboard access, `_app` shows the landing page instead, so there is nothing to load.
  loader: async ({ context, deps }) => {
    if (!context.dashboardAccess) return
    const dates = deps.dates
    if (!deps.app) {
      await context.queryClient.ensureQueryData(overviewQuery(dates))
      return
    }
    const known = (list: { id: string }[]) => list.some((app) => app.id === deps.app)
    // The list may be cached from before the app was added, so ask again before giving up.
    const found =
      known(await context.queryClient.ensureQueryData(appsQuery())) ||
      known(await context.queryClient.fetchQuery({ ...appsQuery(), staleTime: 0 }))
    // An app that was removed, or an address from before: every app instead.
    if (!found) throw redirect({ to: '/', search: (previous) => ({ ...previous, app: undefined }), replace: true })
    const [timeline] = await Promise.all([
      context.queryClient.ensureQueryData(timelineQuery(deps.app, dates)),
      context.queryClient.ensureQueryData(postsQuery(deps.app, dates)),
      context.queryClient.ensureQueryData(flowQuery(deps.app, dates)),
    ])
    if (!timeline) throw redirect({ to: '/', search: (previous) => ({ ...previous, app: undefined }), replace: true })
  },
  component: OverviewPage,
})

function OverviewPage() {
  const search = Route.useSearch()
  const { app } = search
  const dates = rangeToDates(search)

  return (
    <>
      <PageHeader
        title="Overview"
        scoped
        description={`${formatDay(dates.from)} to ${formatDay(dates.to)}, compared with the ${dayCount(dates)} days before`}
        actions={
          <>
            {app && (
              <Button asChild variant="outline">
                <Link to="/settings/apps/$appId" params={{ appId: app }}>
                  <Settings aria-hidden="true" />
                  Settings
                </Link>
              </Button>
            )}
            <RangePicker />
            {/* One app's page has its timeline; every app's has no charts over time. */}
            {app && <GroupingSwitch />}
          </>
        }
      />
      <PageBody>
        <RecapReady />
        <DemoInUse />
        <NewApps />
        {app ? <AppOverview appId={app} dates={dates} /> : <Portfolio dates={dates} />}
      </PageBody>
    </>
  )
}

/**
 * One line when an integration found a new app or project, such as an app just published on App
 * Store Connect: it counts nowhere until it is added, on the Add app page, where it is marked new.
 */
function NewApps() {
  const { found } = useAttention()
  if (found.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-warning-soft px-4 py-2.5 text-sm text-warning">
      <Inbox aria-hidden="true" className="size-4 shrink-0" />
      <span className="font-medium">{foundLine(found)}.</span>
      <Link to="/settings/apps/new" className="inline-flex items-center gap-1 font-medium underline underline-offset-4">
        Review
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </div>
  )
}

/**
 * From a month's last day through the 7th of the next (UTC), a line saying the month's recap is
 * ready, when it has a card to offer. The whole line opens the recap: its link is stretched over
 * it, with only the close button on top. Closed, it stays closed for that month in this browser.
 */
function RecapReady() {
  // Worked out once: the page does not change its mind while it is open.
  const [month] = useState(() => bannerMonth())
  const dismissed = useRecapBannerDismissed(month)
  const { data } = useQuery({ ...recapQuery(month ?? undefined), enabled: month !== null && !dismissed })
  if (month === null || dismissed || !data || data.month !== month || offeredCards(data).length === 0) return null
  return (
    <div className="relative flex items-center gap-3 rounded-lg bg-card py-1.5 pr-1.5 pl-4 text-sm ring-1 ring-foreground/10 transition-colors has-[a:hover]:bg-muted has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50">
      <Images aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-1">
        <span className="font-medium">Your {monthLong(month)} recap is ready.</span>
        <Link
          to="/recap"
          className="inline-flex items-center gap-1 font-medium underline underline-offset-4 outline-none after:absolute after:inset-0 after:rounded-lg"
        >
          See the cards
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      </p>
      <Button
        variant="ghost"
        size="icon-sm"
        className="relative z-10"
        aria-label="Dismiss"
        onClick={() => dismissRecapBanner(month)}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

/** Every app at once: the funnel added up, then each app's. */
function Portfolio({ dates }: { dates: Dates }) {
  const { data } = useSuspenseQuery(overviewQuery(dates))

  if (data.apps.length === 0) {
    return (
      <Empty className="border border-dashed bg-card">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LayoutDashboard />
          </EmptyMedia>
          <EmptyTitle>No apps yet</EmptyTitle>
          <EmptyDescription>
            Connect App Store Connect, Google Play or your social accounts in Integrations, then add the apps you
            want to track.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          <Button asChild>
            <Link to="/settings/integrations">Set up integrations</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/settings/apps/new">Add app</Link>
          </Button>
        </EmptyContent>
        <LoadDemo />
      </Empty>
    )
  }

  return (
    <>
      <FunnelBand
        totals={data.totals}
        previous={data.comparable ? data.previousTotals : null}
        reporting={reportingOf(data.reporting)}
      />
      <Panel title="Apps" description="Each app's funnel over the same days. Select a column heading to sort by it." bodyClassName="">
        <AppsTable apps={data.apps} />
      </Panel>
    </>
  )
}

/**
 * On an empty self-hosted dashboard, a way to look around with made-up apps first. Only while
 * there are no apps, so demo numbers never sit beside real ones; the hosted AppHQ has none.
 */
function LoadDemo() {
  const { hosted } = useSite()
  const queryClient = useQueryClient()
  const loadDemo = useServerFn(loadDemoDataFn)
  const load = useMutation({
    mutationFn: () => loadDemo(),
    onSuccess: () => {
      toast.success('Demo data loaded.')
      void queryClient.invalidateQueries()
    },
    onError: () => toast.error('Could not load the demo data. Try again.'),
  })
  if (hosted) return null
  return (
    <p className="text-sm text-muted-foreground">
      Just looking around?{' '}
      <Button
        variant="link"
        className="h-auto p-0 font-medium text-foreground"
        onClick={() => load.mutate()}
        disabled={load.isPending}
      >
        {load.isPending && <Spinner />}
        {load.isPending ? 'Loading demo data…' : 'Load demo data'}
      </Button>
    </p>
  )
}

/** While the made-up apps are in, a line saying so, with the way to remove them. */
function DemoInUse() {
  const { data: apps } = useQuery(appsQuery())
  const queryClient = useQueryClient()
  const removeDemo = useServerFn(removeDemoDataFn)
  const remove = useMutation({
    mutationFn: () => removeDemo(),
    onSuccess: () => {
      toast.success('Demo data removed.')
      void queryClient.invalidateQueries()
    },
    onError: () => toast.error('Could not remove the demo data. Try again.'),
  })
  if (!apps?.some((app) => app.demo)) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-card py-1.5 pr-1.5 pl-4 text-sm ring-1 ring-foreground/10">
      <FlaskConical aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 py-1">
        <span className="font-medium">You are looking at demo data.</span>{' '}
        <span className="text-muted-foreground">The demo apps and their numbers are made up.</span>
      </span>
      <Button variant="outline" size="sm" onClick={() => remove.mutate()} disabled={remove.isPending}>
        {remove.isPending && <Spinner />}
        {remove.isPending ? 'Removing…' : 'Remove demo data'}
      </Button>
    </div>
  )
}
