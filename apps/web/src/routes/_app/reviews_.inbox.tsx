import { useMutation, useQuery, useQueryClient, useSuspenseInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { CheckCheck, ListFilter, MessageSquareText, Search as SearchIcon, Settings2, Star, X } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { PageBody, PageHeader } from '@/components/PageHeader'
import { SourceLogo } from '@/components/SourceLogo'
import { AttackAlerts } from '@/components/reviews/AttackAlert'
import { ReviewCard } from '@/components/reviews/ReviewCard'
import { Segmented } from '@/components/Segmented'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { markReviewsFn } from '@/fns/reviews'
import { formatCount } from '@/lib/format'
import {
  appsQuery,
  replyTemplatesQuery,
  reviewAiStatusQuery,
  reviewAlertsQuery,
  reviewSummaryQuery,
  reviewsQuery,
  type ReviewFilters,
  type ReviewSummary,
} from '@/lib/queries'
import { sourceLabel } from '@/lib/sources'
import { cn } from '@/lib/utils'

/** The inbox's own filters. The app is the dashboard's `?app=`, the same one as on every page. */
const searchSchema = z.object({
  store: z.enum(['app_store', 'google_play']).optional().catch(undefined),
  rating: z.coerce.number().int().min(1).max(5).optional().catch(undefined),
  /** To do when left out, so the inbox opens on what still needs you. */
  status: z.enum(['done', 'all']).optional().catch(undefined),
  /** Words to look for in the title or text. */
  q: z.string().max(100).optional().catch(undefined),
})

type Search = z.infer<typeof searchSchema> & { app?: string }

const filtersOf = (search: Search): ReviewFilters => ({
  appId: search.app,
  store: search.store,
  rating: search.rating,
  status: search.status === 'all' ? undefined : (search.status ?? 'todo'),
  search: search.q?.trim() || undefined,
})

export const Route = createFileRoute('/_app/reviews_/inbox')({
  head: () => ({ meta: [{ title: 'Reviews · AppHQ' }] }),
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureInfiniteQueryData(reviewsQuery(filtersOf(deps))),
      context.queryClient.ensureQueryData(reviewSummaryQuery({ appId: deps.app, store: deps.store })),
      context.queryClient.ensureQueryData(appsQuery()),
      context.queryClient.ensureQueryData(reviewAiStatusQuery()).catch(() => undefined),
    ]),
  component: ReviewsPage,
})

/** Written App Store and Google Play reviews in one inbox, newest first. */
function ReviewsPage() {
  const search = Route.useSearch()
  const filters = filtersOf(search)
  const reviews = useSuspenseInfiniteQuery(reviewsQuery(filters))
  const { data: summary } = useSuspenseQuery(reviewSummaryQuery({ appId: search.app, store: search.store }))
  const list = reviews.data.pages.flatMap((page) => page.reviews)
  const { data: apps } = useSuspenseQuery(appsQuery())
  const iconOf = (appId: string) => apps.find((app) => app.id === appId)?.iconUrl ?? null
  const mark = useMark()
  const filtered =
    search.rating !== undefined || search.store !== undefined || search.status !== undefined || Boolean(search.q?.trim())
  const ai = useQuery(reviewAiStatusQuery()).data?.enabled ?? false
  const templates = useQuery(replyTemplatesQuery()).data ?? []
  const alerts = useQuery(reviewAlertsQuery(search.app)).data?.alerts ?? []
  // Reviews in other languages are being translated in the background; the list looks again shortly.
  const translating = reviews.data.pages[0]?.translating ?? false

  return (
    <>
      <PageHeader
        title="Reviews"
        scoped
        crumbs={[{ label: 'Ratings & reviews', to: '/reviews' }]}
        actions={
          <>
            {translating && (
              <span className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Spinner />
                Translating reviews
              </span>
            )}
            {summary.todo > 0 && search.status !== 'done' && (
              <Button variant="outline" disabled={mark.isPending} onClick={() => mark.mutate({ filters, done: true, all: true })}>
                <CheckCheck aria-hidden="true" />
                Mark all as done
              </Button>
            )}
            <Button asChild variant="ghost" size="icon" aria-label="Review settings" title="Review settings">
              <Link to="/settings/reviews">
                <Settings2 aria-hidden="true" />
              </Link>
            </Button>
          </>
        }
      />
      <PageBody>
        <div className="min-w-0 space-y-4">
            <AttackAlerts alerts={alerts} />
            <Filters search={search} summary={summary} />
            {list.length === 0 ? (
              <NoReviews todo={search.status === undefined && !filtered && summary.total > 0} filtered={filtered || summary.total > 0} />
            ) : (
              // One card for the list, the reviews parted by rules rather than each in a card of its own.
              <ul className="divide-y overflow-hidden rounded-xl bg-card text-sm text-card-foreground ring-1 ring-foreground/10">
                {list.map((review) => (
                  <li key={review.id}>
                    <ReviewCard
                      review={review}
                      iconUrl={iconOf(review.appId)}
                      showApp={!search.app}
                      ai={ai}
                      templates={templates}
                      onMark={(done) => mark.mutate({ ids: [review.id], done })}
                      pending={mark.isPending}
                    />
                  </li>
                ))}
              </ul>
            )}
            {reviews.hasNextPage && (
              <div className="flex justify-center">
                <Button variant="outline" disabled={reviews.isFetchingNextPage} onClick={() => void reviews.fetchNextPage()}>
                  {reviews.isFetchingNextPage && <Spinner />}
                  Show older reviews
                </Button>
              </div>
            )}
        </div>
      </PageBody>
    </>
  )
}

/**
 * Marking reviews done or to do again, then refreshing the inbox and the sidebar's count. A
 * review marked done leaves the To do list, so the toast offers to bring it back.
 */
function useMark() {
  const markReviews = useServerFn(markReviewsFn)
  const queryClient = useQueryClient()
  const mark = useMutation({
    mutationFn: (input: { ids?: string[]; filters?: ReviewFilters; done: boolean; all?: boolean }) =>
      markReviews({ data: { ids: input.ids, filters: input.filters, done: input.done } }),
    onSuccess: async (result, input) => {
      if (input.all) toast.success(result.changed === 1 ? 'Marked 1 review as done.' : `Marked ${result.changed} reviews as done.`)
      else if (input.done && input.ids)
        toast.success('Marked as done.', { action: { label: 'Undo', onClick: () => mark.mutate({ ids: input.ids, done: false }) } })
      await queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
    onError: () => toast.error('Could not save that. Try again.'),
  })
  return mark
}

/** The select's value for "no filter"; Radix keeps the empty string for its placeholder. */
const ANY = 'any'

/** The status select's value for To do, the inbox's default, kept out of the address. */
const TODO = 'todo'
const STATUS_LABELS = { todo: 'To do', done: 'Done', all: 'All' } as const

/**
 * The inbox's own filters: the status first, as one-click views with their counts, then words to
 * look for, then the rest behind the filter button, each one in use shown as a chip that removes
 * it. The app is chosen in the top bar, as on every page.
 */
function Filters({ search, summary }: { search: Search; summary: ReviewSummary }) {
  const navigate = useNavigate()
  const set = (patch: Partial<Search>) =>
    void navigate({ to: '/reviews/inbox', search: (previous) => ({ ...previous, ...patch }) })
  // The counts cover the app and store, not the rating or words; with those set they would not
  // match the list, so they are left out.
  const counted = search.rating === undefined && !search.q?.trim()
  const counts = { todo: summary.todo, done: summary.total - summary.todo, all: summary.total }
  // Each rating's count in the status shown, so a choice says how many reviews it will list. The
  // words searched for are not counted, so with words the counts are left out.
  const status = search.status ?? TODO
  const byRating = (row: ReviewSummary['distribution'][number]) =>
    status === TODO ? row.todo : status === 'done' ? row.count - row.todo : row.count
  const ratingCounted = !search.q?.trim()
  const chips = [
    search.store && { key: 'store', label: sourceLabel(search.store), clear: () => set({ store: undefined }) },
    search.rating && {
      key: 'rating',
      label: `${search.rating} ${search.rating === 1 ? 'star' : 'stars'}`,
      clear: () => set({ rating: undefined }),
    },
  ].filter((chip) => !!chip)

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Segmented
          label="Status"
          value={search.status ?? TODO}
          onChange={(status) => set({ status: status === TODO ? undefined : status })}
          options={([TODO, 'done', 'all'] as const).map((status) => ({
            value: status,
            label: (
              <>
                {STATUS_LABELS[status]}
                {counted && <span className="figures text-xs text-muted-foreground">{formatCount(counts[status])}</span>}
              </>
            ),
          }))}
        />
        <div className="ml-auto flex gap-2">
          <SearchBox value={search.q ?? ''} onChange={(q) => set({ q: q || undefined })} />
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="relative bg-card"
                aria-label={chips.length ? `Filters, ${chips.length} in use` : 'Filters'}
                title="Filters"
              >
                <ListFilter aria-hidden="true" />
                {chips.length > 0 && (
                  <span className="figures absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-foreground text-[10px] font-semibold text-background">
                    {chips.length}
                  </span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto gap-4 p-3">
              <div className="grid gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">Store</p>
                <Segmented
                  label="Store"
                  value={search.store ?? ANY}
                  onChange={(store) => set({ store: store === ANY ? undefined : store })}
                  options={[
                    { value: ANY, label: 'Both' },
                    ...(['app_store', 'google_play'] as const).map((store) => ({
                      value: store,
                      label: (
                        <>
                          <SourceLogo source={store} decorative />
                          {sourceLabel(store)}
                        </>
                      ),
                    })),
                  ]}
                />
              </div>
              <div className="grid gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">Rating</p>
                <Segmented
                  label="Rating"
                  value={search.rating ? String(search.rating) : ANY}
                  onChange={(rating) => set({ rating: rating === ANY ? undefined : Number(rating) })}
                  options={[
                    { value: ANY, label: 'Any' },
                    ...summary.distribution.map((row) => ({
                      value: String(row.rating),
                      label: (
                        <>
                          {row.rating}
                          <Star aria-hidden="true" className="size-3 fill-current" />
                          <span className="sr-only">{row.rating === 1 ? ' star' : ' stars'}</span>
                          {ratingCounted && <span className="figures text-xs text-muted-foreground">{formatCount(byRating(row))}</span>}
                        </>
                      ),
                    })),
                  ]}
                />
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <Button key={chip.key} variant="secondary" size="xs" onClick={chip.clear} aria-label={`Remove the filter ${chip.label}`}>
              {chip.label}
              <X aria-hidden="true" />
            </Button>
          ))}
          {chips.length > 1 && (
            <Button variant="ghost" size="xs" onClick={() => set({ store: undefined, rating: undefined })}>
              Clear all
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Words to look for, sent a moment after typing stops. Folded to an icon until clicked, and
 * folded again when left empty; Escape clears the words, then folds it.
 */
function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  const [open, setOpen] = useState(Boolean(value))
  const input = useRef<HTMLInputElement>(null)
  // The address changes from elsewhere too: a cleared filter, the back button.
  useEffect(() => {
    setText(value)
    if (value) setOpen(true)
  }, [value])
  useEffect(() => {
    if (text.trim() === value.trim()) return
    const timer = setTimeout(() => onChange(text.trim()), 300)
    return () => clearTimeout(timer)
  }, [text, value, onChange])
  const expanded = open || Boolean(text)

  return (
    <div
      className={cn(
        'relative h-8 shrink-0 transition-[width] duration-200 ease-out motion-reduce:transition-none',
        expanded ? 'w-56' : 'w-8',
      )}
    >
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={input}
        type="search"
        aria-label="Search reviews"
        placeholder={expanded ? 'Search reviews' : undefined}
        tabIndex={expanded ? undefined : -1}
        value={text}
        maxLength={100}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          if (!text.trim()) setOpen(false)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          if (text) setText('')
          else event.currentTarget.blur()
        }}
        // Folded, the box drops its padding: the padding alone is wider than the icon, and would
        // push the box out behind the filter button.
        className={cn('h-8 bg-card [&::-webkit-search-cancel-button]:hidden', expanded ? 'pr-7 pl-8' : 'px-0')}
      />
      {!expanded && (
        <button
          type="button"
          aria-label="Search reviews"
          title="Search reviews"
          onClick={() => {
            setOpen(true)
            input.current?.focus()
          }}
          className="absolute inset-0 rounded-lg hover:bg-muted/60"
        />
      )}
      {expanded && text && (
        <button
          type="button"
          aria-label="Clear the search"
          // Keeps the focus in the box, so it stays open for new words.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setText('')}
          className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  )
}

function NoReviews({ todo, filtered }: { todo: boolean; filtered: boolean }) {
  if (todo) {
    return (
      <Empty className="border border-dashed bg-card">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCheck />
          </EmptyMedia>
          <EmptyTitle>Nothing to do</EmptyTitle>
          <EmptyDescription>
            Every review is replied to or marked done.{' '}
            <Link to="/reviews/inbox" search={(previous) => ({ ...previous, status: 'all' })}>
              Show all reviews
            </Link>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <Empty className="border border-dashed bg-card">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessageSquareText />
        </EmptyMedia>
        <EmptyTitle>{filtered ? 'No reviews match' : 'No reviews yet'}</EmptyTitle>
        <EmptyDescription>
          {filtered ? (
            'Try another app, store, rating, status or search.'
          ) : (
            <>
              Reviews arrive with each sync from App Store Connect and Google Play, for the apps you track. Connect
              them in <Link to="/settings/integrations">Integrations</Link>.
            </>
          )}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
