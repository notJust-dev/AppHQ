import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { createColumnHelper, useTable } from '@tanstack/react-table'
import { ArrowRight, Star } from 'lucide-react'
import { useMemo } from 'react'
import { AppIcon } from '@/components/AppIcon'
import { DataTable, sortableFeatures, type SortableFeatures } from '@/components/DataTable'
import { Delta } from '@/components/Delta'
import { NoData } from '@/components/NoData'
import { PageBody, PageHeader } from '@/components/PageHeader'
import { Panel, PanelTitles } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SourceLogo } from '@/components/SourceLogo'
import { Stat, StatGrid } from '@/components/performance/Stat'
import { AttackAlerts } from '@/components/reviews/AttackAlert'
import { RatingMove } from '@/components/reviews/RatingMove'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { change, formatCount } from '@/lib/format'
import {
  appsQuery,
  ratingsOverviewQuery,
  reviewAlertsQuery,
  reviewSummaryQuery,
  type AppSummary,
  type RatingsOverview,
  type ReviewSummary,
} from '@/lib/queries'
import { cn } from '@/lib/utils'

/**
 * How the apps are rated and what waits for an answer. Every app: the totals, then a row per app,
 * the ones needing attention first. One app: its ratings, then how its written reviews spread.
 */
export const Route = createFileRoute('/_app/reviews')({
  head: () => ({ meta: [{ title: 'Ratings & reviews · AppHQ' }] }),
  loaderDeps: ({ search }) => ({ app: search.app }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(ratingsOverviewQuery(deps.app)),
      context.queryClient.ensureQueryData(appsQuery()),
      deps.app ? context.queryClient.ensureQueryData(reviewSummaryQuery({ appId: deps.app })) : undefined,
    ]),
  component: RatingsPage,
})

type Ratings = RatingsOverview['apps'][number]

/** The width of a store rating's box in the table, shared by its heading and cells so they line up. */
const STORE_BOX = 'w-28'

const stars = (value: number) => value.toFixed(2)

/** Under the App Store rating: how many ratings it holds and gained. "10,794 ratings · 841 in last 30d". */
function appStoreHint(count: number | null, added: number | null, days: number) {
  return [count !== null && `${formatCount(count)} ratings`, added ? `${formatCount(added)} in last ${days}d` : null].filter(Boolean).join(' · ')
}


function RatingsPage() {
  const search = Route.useSearch()
  const { data } = useSuspenseQuery(ratingsOverviewQuery(search.app))
  const { data: apps } = useSuspenseQuery(appsQuery())
  const alerts = useQuery(reviewAlertsQuery(search.app)).data?.alerts ?? []
  const one = search.app ? (data.apps.find((app) => app.appId === search.app) ?? null) : null
  const { totals, days } = data

  const appStore = one ? one.appStore : totals.appStore
  const googlePlay = one ? one.googlePlay : totals.googlePlay
  const written = one ? one.reviews : totals.reviews

  return (
    <>
      <PageHeader
        title="Overview"
        scoped
        crumbs={[{ label: 'Ratings & reviews', to: '/reviews' }]}
      />
      <PageBody>
        <AttackAlerts alerts={alerts} />
        {data.apps.length === 0 ? (
          <NoRatings />
        ) : (
          <>
            <StatGrid>
              <Stat
                label="App Store rating"
                icon={<SourceLogo source="app_store" decorative className="size-3.5" />}
                value={appStore?.rating ?? null}
                compared={false}
                format={stars}
                beside={<RatingMove value={appStore?.change ?? null} className="text-sm" />}
                hint={appStore ? appStoreHint(appStore.count, appStore.newRatings, days) : undefined}
              />
              <Stat
                label="Google Play rating"
                icon={<SourceLogo source="google_play" decorative className="size-3.5" />}
                value={googlePlay?.rating ?? null}
                compared={false}
                format={stars}
                beside={<RatingMove value={googlePlay?.change ?? null} className="text-sm" />}
                hint={googlePlay ? '' : undefined}
              />
              <Stat
                label="Written reviews"
                value={written.total}
                compared={false}
                format={formatCount}
                hint={
                  <>
                    {formatCount(written.count)} in last {days}d
                    {written.previousCount > 0 && (
                      <>
                        {' · '}
                        <Delta change={change(written.count, written.previousCount)} />
                      </>
                    )}
                  </>
                }
              />
</StatGrid>
            {/* Section titles sit above their cards, as in Settings: one box per section, not two. */}
            <PanelTitles.Provider value="outside">
              {one ? (
                <WrittenReviews appId={one.appId} />
              ) : (
                <Panel title="Apps" bodyClassName="">
                  <RatingsTable rows={data.apps} apps={apps} days={days} />
                </Panel>
              )}
            </PanelTitles.Provider>
          </>
        )}
      </PageBody>
    </>
  )
}

const helper = createColumnHelper<SortableFeatures, Ratings & { app: AppSummary | undefined }>()

/**
 * A row per app. Opens sorted by what waits: low-rated reviews to do first, then the rest to do.
 * Apps with no reading for a column stay at the bottom whichever way it is sorted.
 */
function RatingsTable({ rows, apps, days }: { rows: Ratings[]; apps: AppSummary[]; days: number }) {
  const data = useMemo(() => rows.map((row) => ({ ...row, app: apps.find((app) => app.id === row.appId) })), [rows, apps])
  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor((row) => row.app?.name ?? '', {
          id: 'app',
          header: 'App',
          sortFn: 'alphanumeric',
          cell: (info) => {
            const { app, appId } = info.row.original
            return (
              <span className="flex items-center gap-3">
                <AppIcon app={{ name: app?.name ?? '?', iconUrl: app?.iconUrl ?? null }} className="size-7 text-xs" />
                <Link to="/reviews" search={(previous) => ({ ...previous, app: appId })} className="hover:underline hover:underline-offset-4">
                  <Private>{app?.name ?? 'Removed app'}</Private>
                </Link>
              </span>
            )
          },
        }),
        helper.accessor((row) => row.appStore?.rating, {
          id: 'appStore',
          header: () => <StoreHeading store="app_store">App Store</StoreHeading>,
          sortUndefined: 'last',
          meta: { align: 'right', headBox: STORE_BOX },
          cell: (info) => {
            const rating = info.row.original.appStore
            if (!rating) return <Missing />
            return <StoreRating rating={rating.rating} change={rating.change} count={rating.count} added={rating.newRatings} />
          },
        }),
        helper.accessor((row) => row.googlePlay?.rating, {
          id: 'googlePlay',
          header: () => <StoreHeading store="google_play">Google Play</StoreHeading>,
          sortUndefined: 'last',
          meta: { align: 'right', headBox: STORE_BOX },
          cell: (info) => {
            const rating = info.row.original.googlePlay
            if (!rating) return <Missing />
            return <StoreRating rating={rating.rating} change={rating.change} />
          },
        }),
        // Shown as the total with the period's gain under it, like the store ratings; sorted by the
        // gain, which says how active an app is now.
        helper.accessor((row) => row.reviews.count, {
          id: 'reviews',
          header: 'Written reviews',
          sortDescFirst: true,
          meta: { align: 'right' },
          cell: (info) => {
            const { reviews } = info.row.original
            return (
              <>
                <span className="figures block font-medium">{formatCount(reviews.total)}</span>
                {reviews.count > 0 && (
                  <span className="figures block text-xs text-muted-foreground">
                    {formatCount(reviews.count)} in last {days}d
                  </span>
                )}
              </>
            )
          },
        }),
        // Low-rated reviews to do weigh most: one of those outranks any number of kind ones.
        helper.accessor((row) => row.todoLow * 1_000_000 + row.todo, {
          id: 'todo',
          header: 'To do',
          sortDescFirst: true,
          meta: { align: 'right' },
          cell: (info) => {
            const { todo, todoLow, appId } = info.row.original
            if (todo === 0) return <span className="figures font-medium text-muted-foreground">0</span>
            return (
              <Link to="/reviews/inbox" search={(previous) => ({ ...previous, app: appId })} className="group block">
                <span className="figures block font-medium group-hover:underline group-hover:underline-offset-4">{formatCount(todo)}</span>
                {todoLow > 0 && <span className="block text-xs text-negative">{formatCount(todoLow)} at 1–2 stars</span>}
              </Link>
            )
          },
        }),
      ]),
    [days],
  )

  const table = useTable({
    features: sortableFeatures,
    columns,
    data,
    initialState: { sorting: [{ id: 'todo', desc: true }] },
    enableSortingRemoval: false,
  })

  return <DataTable table={table} minWidth={680} />
}

function StoreHeading({ store, children }: { store: 'app_store' | 'google_play'; children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <SourceLogo source={store} decorative className="size-3.5" />
      {children}
    </span>
  )
}

/**
 * A store rating, how it moved, and how many ratings it holds, left-aligned in a box of the same
 * width on every row, which sits at the column's right edge: ratings, changes and counts each
 * start in one line down the table.
 */
function StoreRating({
  rating,
  change,
  count,
  added,
}: {
  rating: number
  change: number | null
  count?: number | null
  /** Ratings gained over the period; left out when none were, or there is nothing to compare. */
  added?: number | null
}) {
  return (
    <span className={cn('ml-auto block text-left', STORE_BOX)}>
      <span className="figures flex items-baseline gap-1.5">
        <span className="font-medium">{stars(rating)}</span>
        <RatingMove value={change} />
      </span>
      {count != null && (
        <span className="block text-xs whitespace-nowrap text-muted-foreground">
          {formatCount(count)} ratings
          {added ? <span className="figures"> · +{formatCount(added)}</span> : null}
        </span>
      )}
    </span>
  )
}

function Missing() {
  return (
    <span className="text-faint">
      <NoData />
    </span>
  )
}

/**
 * One app's written reviews: their average, how the stars spread (each bar opens the inbox on
 * that rating), and the last 30 days against the 30 before.
 */
function WrittenReviews({ appId }: { appId: string }) {
  const { data: summary } = useSuspenseQuery(reviewSummaryQuery({ appId }))
  return (
    <Panel
      title="Written reviews"
    >
      {summary.total === 0 ? (
        <p className="text-sm text-muted-foreground">No written reviews yet.</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-[12rem_minmax(0,1fr)]">
          <div>
            <p className="flex items-baseline gap-2">
              <span className="figures text-3xl leading-none font-semibold tracking-tight">{summary.average?.toFixed(1) ?? '–'}</span>
              <span className="text-sm text-muted-foreground">average</span>
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground">From {formatCount(summary.total)} written reviews</p>
            <RecentReviews summary={summary} />
          </div>
          <Distribution summary={summary} appId={appId} />
        </div>
      )}
    </Panel>
  )
}

function RecentReviews({ summary }: { summary: ReviewSummary }) {
  const { recent, previous, recentDays } = summary
  return (
    <p className="mt-4 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">Last {recentDays} days:</span> {formatCount(recent.count)}{' '}
      {recent.count === 1 ? 'review' : 'reviews'}
      {recent.average !== null && `, averaging ${recent.average.toFixed(1)}`}
      {previous.count > 0 && (
        <>
          {' '}
          (<Delta change={change(recent.count, previous.count)} />
          {previous.average !== null && `, from ${previous.average.toFixed(1)}`})
        </>
      )}
    </p>
  )
}

function Distribution({ summary, appId }: { summary: ReviewSummary; appId: string }) {
  const most = Math.max(1, ...summary.distribution.map((row) => row.count))
  return (
    <ol className="space-y-1" aria-label="Written reviews by rating">
      {summary.distribution.map((row) => (
        <li key={row.rating}>
          <Link
            to="/reviews/inbox"
            search={(previous) => ({ ...previous, app: appId, rating: row.rating, status: 'all' as const })}
            aria-label={`${row.rating} ${row.rating === 1 ? 'star' : 'stars'}: ${formatCount(row.count)}. Read them`}
            className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-0.5 text-xs hover:bg-muted"
          >
            <span className="w-3 text-right text-muted-foreground">{row.rating}</span>
            <Star aria-hidden="true" className="size-3 fill-current text-muted-foreground" />
            <span className="h-2 flex-1 rounded-full bg-muted" aria-hidden="true">
              <span
                className="block h-full rounded-full bg-foreground/70"
                style={{ width: `${row.count === 0 ? 0 : Math.max(2, (row.count / most) * 100)}%` }}
              />
            </span>
            <span className="figures w-10 text-right">{formatCount(row.count)}</span>
          </Link>
        </li>
      ))}
    </ol>
  )
}

function NoRatings() {
  return (
    <Empty className="border border-dashed bg-card">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Star />
        </EmptyMedia>
        <EmptyTitle>No ratings yet</EmptyTitle>
        <EmptyDescription>
          Connect App Store Connect or Google Play in Integrations. Ratings and written reviews arrive with the next sync.
        </EmptyDescription>
      </EmptyHeader>
      <Button asChild variant="outline">
        <Link to="/settings/integrations">
          Set up integrations
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </Empty>
  )
}

