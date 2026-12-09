import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { GroupingSwitch } from '@/components/GroupingSwitch'
import { PageBody, PageHeader } from '@/components/PageHeader'
import { Panel } from '@/components/Panel'
import { RangePicker } from '@/components/RangePicker'
import { Delta } from '@/components/Delta'
import { Segmented } from '@/components/Segmented'
import { SourceLogo } from '@/components/SourceLogo'
import { ChartRow, ChartStack } from '@/components/performance/ChartStack'
import { DailyChart } from '@/components/performance/DailyChart'
import { Stat, StatGrid } from '@/components/performance/Stat'
import { RatingMove } from '@/components/reviews/RatingMove'
import { RatingChart, StarsChart } from '@/components/reviews/TrendCharts'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { change, formatCount, formatDay } from '@/lib/format'
import { reviewTrendsQuery, type ReviewTrends } from '@/lib/queries'
import { dayCount, rangeToDates } from '@/lib/range'
import { countryName, flag, languageName } from '@/lib/reviews'

/** The page's own filter. The app, range and grouping are the dashboard's, as on every page. */
const searchSchema = z.object({
  store: z.enum(['app_store', 'google_play']).optional().catch(undefined),
})

/** Reviews over time: how many and how happy, the stores' own rating, and where reviews come from. */
export const Route = createFileRoute('/_app/reviews_/trends')({
  head: () => ({ meta: [{ title: 'Review trends · AppHQ' }] }),
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ dates: rangeToDates(search), app: search.app, store: search.store }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(reviewTrendsQuery({ ...deps.dates, appId: deps.app, store: deps.store })),
  component: TrendsPage,
})

/** Fewer reviews than this and an average says more about one reviewer than about a place. */
const MIN_FOR_AVERAGE = 5

const stars = (value: number) => value.toFixed(2)
const sum = (values: (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0)
/** The latest value of a series that has gaps. */
const latest = (values: (number | null)[]) => [...values].reverse().find((value) => value !== null) ?? null
const earliest = (values: (number | null)[]) => values.find((value) => value !== null) ?? null
/** How a rating moved from the first day of the range that has one to the latest, in hundredths. */
function moveOf(values: (number | null)[]) {
  const first = earliest(values)
  const last = latest(values)
  if (first === null || last === null) return null
  return Math.round((last - first) * 100) / 100
}

function TrendsPage() {
  const search = Route.useSearch()
  const navigate = useNavigate()
  const dates = rangeToDates(search)
  const { data } = useSuspenseQuery(reviewTrendsQuery({ ...dates, appId: search.app, store: search.store }))
  const { storeRating } = data
  const ios = storeRating.app_store
  const play = storeRating.google_play
  const hasIos = ios.average.some((value) => value !== null)
  const hasPlay = play.average.some((value) => value !== null)
  const newRatings = sum(ios.newRatings)
  const iosCount = latest(ios.count)
  const showIos = search.store !== 'google_play'
  const showPlay = search.store !== 'app_store'

  return (
    <>
      <PageHeader
        title="Trends"
        scoped
        crumbs={[{ label: 'Ratings & reviews', to: '/reviews' }]}
        description={`${formatDay(dates.from)} to ${formatDay(dates.to)}, against the ${dayCount(dates)} days before.`}
        actions={
          <>
            <Segmented
              label="Store"
              value={search.store ?? 'both'}
              onChange={(store) => void navigate({ to: '/reviews/trends', search: (previous) => ({ ...previous, store: store === 'both' ? undefined : store }) })}
              options={[
                { value: 'both', label: 'Both' },
                ...(['app_store', 'google_play'] as const).map((store) => ({
                  value: store,
                  label: (
                    <>
                      <SourceLogo source={store} decorative />
                      <span className="sr-only sm:not-sr-only">{store === 'app_store' ? 'App Store' : 'Google Play'}</span>
                    </>
                  ),
                })),
              ]}
            />
            <RangePicker />
            <GroupingSwitch />
          </>
        }
      />
      <PageBody>
        <StatGrid columns={showIos && showPlay ? 3 : undefined}>
          {showIos && (
            <Stat
              label="App Store rating"
              icon={<SourceLogo source="app_store" decorative className="size-3.5" />}
              value={latest(ios.average)}
              compared={false}
              format={stars}
              beside={<RatingMove value={moveOf(ios.average)} className="text-sm" />}
              hint={[iosCount !== null && `${formatCount(iosCount)} ratings`, newRatings > 0 && `${formatCount(newRatings)} new`].filter(Boolean).join(' · ')}
            />
          )}
          {showPlay && (
            <Stat
              label="Google Play rating"
              icon={<SourceLogo source="google_play" decorative className="size-3.5" />}
              value={latest(play.average)}
              compared={false}
              format={stars}
              beside={<RatingMove value={moveOf(play.average)} className="text-sm" />}
              hint=""
            />
          )}
          <Stat label="Written reviews" value={data.totals.count} previous={data.totals.previousCount} format={formatCount} />
        </StatGrid>

        <Panel title="Written reviews" bodyClassName="px-5 pt-4 pb-3">
          <StarsChart days={data.days} byStars={data.byStars} />
        </Panel>

        <Panel
          title="Store rating"
          bodyClassName="pb-3"
        >
          {hasIos || hasPlay ? (
            <ChartStack>
              <ChartRow label="Rating" swatch={showIos && showPlay ? undefined : showIos ? 'bg-store-ios' : 'bg-views'}>
                <RatingChart days={data.days} ratings={{ app_store: showIos ? ios.average : undefined, google_play: showPlay ? play.average : undefined }} />
              </ChartRow>
              {hasIos && showIos && (
                <ChartRow label="New App Store ratings" swatch="bg-store-ios" summary={formatCount(newRatings)}>
                  <DailyChart days={data.days} values={ios.newRatings} label="New ratings" color="var(--store-ios)" height={140} />
                </ChartRow>
              )}
            </ChartStack>
          ) : (
            <p className="px-5 pt-4 text-sm text-muted-foreground">
              Store ratings start with the next sync: the App Store’s once a day, Google Play’s from its monthly reports.
            </p>
          )}
        </Panel>

        <div className="grid items-start gap-6 xl:grid-cols-2">
          {showIos && (
            <OriginsPanel
              title="Reviews by country"
              heading="Country"
              origins={data.origins.countries}
            />
          )}
          {showPlay && (
            <OriginsPanel
              title="Reviews by language"
              heading="Language"
              origins={data.origins.languages}
            />
          )}
          {showIos && <CountryRatingsPanel ratings={data.countryRatings} />}
        </div>
      </PageBody>
    </>
  )
}

type Origin = ReviewTrends['origins']['countries'][number]

function originLabel(origin: Origin) {
  if (origin.kind === 'country' && origin.code) return `${flag(origin.code)} ${countryName(origin.code)}`
  if (origin.kind === 'language' && origin.code) return languageName(origin.code)
  if (origin.kind === 'other') return 'All the rest'
  return 'Not known'
}

/** Where written reviews come from, for one store: how many, against the period before, and their average. */
function OriginsPanel(props: { title: string; heading: string; origins: Origin[] }) {
  return (
    <Panel title={props.title} bodyClassName="">
      {props.origins.length === 0 ? (
        <p className="px-5 py-4 text-muted-foreground">No written reviews in this range.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{props.heading}</TableHead>
              <TableHead className="text-right">Reviews</TableHead>
              <TableHead className="text-right">Change</TableHead>
              <TableHead className="text-right">Average</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.origins.map((origin) => (
              <TableRow key={`${origin.kind}:${origin.code}`}>
                <TableCell>{originLabel(origin)}</TableCell>
                <TableCell className="figures text-right">{formatCount(origin.count)}</TableCell>
                <TableCell className="text-right text-xs">
                  {origin.kind === 'other' ? '' : origin.previousCount > 0 ? <Delta change={change(origin.count, origin.previousCount)} /> : 'New'}
                </TableCell>
                <TableCell className="figures text-right">
                  {origin.average !== null && origin.count >= MIN_FOR_AVERAGE ? (
                    origin.average.toFixed(1)
                  ) : (
                    <span className="text-faint" title={`Averaged from ${MIN_FOR_AVERAGE} reviews or more`}>
                      –
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  )
}

/** The App Store rating in each country it is read in, on the latest day read. */
function CountryRatingsPanel({ ratings }: { ratings: ReviewTrends['countryRatings'] }) {
  return (
    <Panel
      title="App Store rating by country"
      description={ratings.date ? `On ${formatDay(ratings.date)}` : undefined}
      bodyClassName=""
    >
      {ratings.countries.length === 0 ? (
        <p className="px-5 py-4 text-muted-foreground">
          None yet. They arrive with the first sync after App Store Connect is <Link to="/settings/integrations/app-store">connected</Link>.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Country</TableHead>
              <TableHead className="text-right">Ratings</TableHead>
              <TableHead className="text-right">Rating</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ratings.countries.map((country) => (
              <TableRow key={country.code}>
                <TableCell>
                  {flag(country.code)} {countryName(country.code)}
                </TableCell>
                <TableCell className="figures text-right">{formatCount(country.count)}</TableCell>
                <TableCell className="figures text-right">{country.average.toFixed(2)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  )
}
