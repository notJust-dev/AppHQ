import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Download, Images } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { PageBody, PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Switch } from '@/components/ui/switch'
import { recapQuery } from '@/lib/queries'
import {
  CARD_TITLES,
  cardAlt,
  cardFileName,
  cardUrl,
  monthLong,
  monthTitle,
  namesApps,
  offeredCards,
  pdfFileName,
  pdfUrl,
  withoutAppNames,
  type CardId,
  type Recap,
} from '@/lib/recap'
import { setHideAppNames, useHideAppNames } from '@/lib/recap-names'
import { cn } from '@/lib/utils'

/**
 * Recap: the month in shareable cards. Always the one current recap (the month before, until a
 * month's last day), the whole portfolio. The images are asked for with the month this page
 * loaded, so page and images never disagree, even across midnight. Overview links here around
 * the turn of the month (`RecapReady`); the sidebar does not list it.
 */
export const Route = createFileRoute('/_app/recap')({
  loader: ({ context }) => context.queryClient.ensureQueryData(recapQuery()),
  head: () => ({ meta: [{ title: 'Recap · AppHQ' }] }),
  component: RecapPage,
})

function RecapPage() {
  const { data } = useSuspenseQuery(recapQuery())
  const cards = offeredCards(data)
  const hideNames = useHideAppNames()
  const [downloading, setDownloading] = useState(false)
  const switchId = useId()

  return (
    <>
      <PageHeader
        // Reached from Overview's month-end line, not from the sidebar: the way back is shown.
        crumbs={[{ label: 'Overview', to: '/' }]}
        title={`${monthTitle(data.month)} recap`}
        actions={
          cards.length > 0 && (
            <>
              {cards.some(namesApps) && (
                <div className="mr-2 flex items-center gap-2">
                  <Switch
                    id={switchId}
                    checked={hideNames === true}
                    disabled={hideNames === null}
                    onCheckedChange={setHideAppNames}
                  />
                  <label htmlFor={switchId} className="text-sm">
                    Hide app names
                  </label>
                </div>
              )}
              <Button onClick={() => setDownloading(true)}>
                <Download aria-hidden="true" />
                Download
              </Button>
            </>
          )
        }
      />
      <PageBody>
        {cards.length === 0 ? (
          <NoRecap recap={data} />
        ) : (
          <CardRow count={cards.length}>
            {cards.map((card) => (
              <CardPreview key={card} card={card} recap={data} hideNames={hideNames} />
            ))}
          </CardRow>
        )}
      </PageBody>
      {cards.length > 0 && (
        <DownloadDialog
          key={data.month}
          open={downloading}
          onOpenChange={setDownloading}
          recap={data}
          cards={cards}
          hideNames={hideNames === true}
        />
      )}
    </>
  )
}

/** Saves a file from this server, as a link with `download` would. */
function save(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
}

/** Scrolling that moves, unless the person asked their device for less motion. */
const scrolling = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth')

/**
 * The cards in one row, from the general card to the specific ones, two to a wide screen.
 * The row scrolls sideways out to the page's edges, a card at a time, the next one showing, and
 * draws no scrollbar: under a row that scrolls sit a dot for each place it stops, the current
 * one filled, between arrows that step through them. Several cards show at once on a wide
 * screen, so the row stops in fewer places than it has cards. The padding keeps the cards'
 * outlines from being cut off.
 */
function CardRow({ count, children }: { count: number; children: ReactNode }) {
  const row = useRef<HTMLUListElement>(null)
  // How far the row is scrolled at each place it stops, and which of those it is at.
  const [view, setView] = useState<{ stops: number[]; at: number }>({ stops: [0], at: 0 })

  useEffect(() => {
    const list = row.current
    const first = list?.firstElementChild
    if (!list || !first) return
    const update = () => {
      // Each card stops at the row's start, until the row runs out: the last few share its end.
      const end = list.scrollWidth - list.clientWidth
      const start = first.getBoundingClientRect().left
      const stops: number[] = []
      for (const card of list.children) {
        const stop = Math.min(Math.round(card.getBoundingClientRect().left - start), end)
        if (stops.length === 0 || stop - (stops.at(-1) ?? 0) > 1) stops.push(stop)
      }
      const at = stops.reduce((nearest, stop, index) => {
        return Math.abs(stop - list.scrollLeft) < Math.abs((stops[nearest] ?? 0) - list.scrollLeft) ? index : nearest
      }, 0)
      setView((now) => (now.at === at && now.stops.join() === stops.join() ? now : { stops, at }))
    }
    update()
    list.addEventListener('scroll', update, { passive: true })
    const resized = new ResizeObserver(update)
    resized.observe(list)
    return () => {
      list.removeEventListener('scroll', update)
      resized.disconnect()
    }
  }, [count])

  const go = (stop: number) => {
    const left = view.stops[stop]
    if (left !== undefined) row.current?.scrollTo({ left, behavior: scrolling() })
  }

  const last = view.stops.length - 1
  return (
    <div>
      <ul
        ref={row}
        aria-label="Cards"
        className="-mx-5 -my-1 flex snap-x snap-mandatory scroll-px-5 gap-4 overflow-x-auto px-5 py-1 [scrollbar-width:none] sm:-mx-8 sm:scroll-px-8 sm:gap-6 sm:px-8 [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </ul>
      {last > 0 && (
        <div className="mt-5 flex items-center justify-center gap-2">
          <Button
            variant="outline"
            size="icon-sm"
            className="rounded-full"
            aria-label="Earlier cards"
            disabled={view.at === 0}
            onClick={() => go(view.at - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          {/* The arrows do the same from the keyboard, so Tab skips the dots. */}
          <div className="flex items-center">
            {view.stops.map((stop, index) => (
              <button
                key={stop}
                type="button"
                tabIndex={-1}
                aria-label={`Cards, position ${index + 1} of ${view.stops.length}`}
                aria-current={index === view.at ? 'true' : undefined}
                onClick={() => go(index)}
                className="group grid size-5 place-items-center"
              >
                <span
                  className={cn(
                    'size-2 rounded-full transition-colors',
                    index === view.at ? 'bg-foreground' : 'bg-muted-foreground/40 group-hover:bg-muted-foreground',
                  )}
                />
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="icon-sm"
            className="rounded-full"
            aria-label="More cards"
            disabled={view.at === last}
            onClick={() => go(view.at + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * A card as it will be shared: the full-size image itself, so the browser's own menu (a right
 * click, or a long press on a phone) copies or saves it, and it can be dragged into a post. A
 * card that names apps waits until this browser's choice about names is known, so the names
 * never show first.
 */
function CardPreview({ card, recap, hideNames }: { card: CardId; recap: Recap; hideNames: boolean | null }) {
  const waiting = namesApps(card) && hideNames === null
  const hidden = hideNames === true
  const url = cardUrl(card, recap.month, hidden)
  return (
    // Past a phone's width two cards fit side by side with the next one showing, but never
    // taller than the window leaves room for, so a card and the dots stay on one screen.
    <li className="w-[78%] shrink-0 snap-start sm:w-[46%] sm:max-w-[calc((100dvh-15rem)*0.8)] sm:min-w-72">
      <div
        data-private={namesApps(card) && !hidden ? '' : undefined}
        className="aspect-[4/5] overflow-hidden rounded-xl bg-[#151618] ring-1 ring-foreground/10"
      >
        {!waiting && (
          <img
            src={url}
            alt={cardAlt(card, hidden ? withoutAppNames(recap) : recap)}
            width={1080}
            height={1350}
            className="block h-auto w-full"
          />
        )}
      </div>
    </li>
  )
}

type Format = 'png' | 'pdf'

const FORMATS: { key: Format; title: string; description: string }[] = [
  { key: 'png', title: 'Images', description: 'A PNG for each card, for X or Instagram.' },
  { key: 'pdf', title: 'PDF', description: 'One file with a page for each card, for a LinkedIn carousel.' },
]

/** What the popup's button will do: "Download 3 images", "Download image", "Download PDF". */
function downloadLabel(format: Format, count: number): string {
  if (format === 'pdf') return 'Download PDF'
  if (count === 1) return 'Download image'
  return count === 0 ? 'Download images' : `Download ${count} images`
}

/** Several cards at once: which ones, and as images or as one PDF. They come as the page shows them. */
function DownloadDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  recap: Recap
  cards: CardId[]
  hideNames: boolean
}) {
  const { recap, cards, hideNames } = props
  const [chosen, setChosen] = useState<CardId[]>(cards)
  const [format, setFormat] = useState<Format>('png')
  const selected = cards.filter((card) => chosen.includes(card))

  const download = async () => {
    props.onOpenChange(false)
    if (format === 'pdf') return save(pdfUrl(selected, recap.month, hideNames), pdfFileName(recap.month))
    // One file at a time: browsers drop downloads that start together.
    for (const [index, card] of selected.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 400))
      save(cardUrl(card, recap.month, hideNames), cardFileName(card, recap.month))
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* No description: the two questions say it all. */}
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Download the recap</DialogTitle>
        </DialogHeader>

        <fieldset className="grid gap-2.5">
          <legend className="mb-2.5 text-sm font-medium">Cards</legend>
          {cards.map((card) => (
            <label key={card} className="flex items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={chosen.includes(card)}
                onChange={(event) =>
                  setChosen((list) => (event.target.checked ? [...list, card] : list.filter((each) => each !== card)))
                }
              />
              {CARD_TITLES[card]}
            </label>
          ))}
        </fieldset>

        <fieldset className="grid gap-2.5">
          <legend className="mb-2.5 text-sm font-medium">Format</legend>
          {FORMATS.map((option) => (
            <label key={option.key} className="flex items-start gap-2.5 text-sm">
              <input
                type="radio"
                name="recap-format"
                className="mt-0.5 size-4 accent-primary"
                checked={format === option.key}
                onChange={() => setFormat(option.key)}
              />
              <span>
                {option.title}
                <span className="block text-muted-foreground">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button disabled={selected.length === 0} onClick={download}>
            <Download aria-hidden="true" />
            {downloadLabel(format, selected.length)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Nothing to put on a card yet: say what feeds the recap. */
function NoRecap({ recap }: { recap: Recap }) {
  return (
    <Empty className="border border-dashed bg-card">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Images />
        </EmptyMedia>
        <EmptyTitle>Nothing to recap for {monthLong(recap.month)}</EmptyTitle>
        <EmptyDescription>
          The recap is made from the month’s numbers. Connect RevenueCat for revenue and MRR, App Store Connect or
          Google Play for downloads, or TikTok, Instagram, Facebook or YouTube for views. Once they have synced a
          month, its cards show up here.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button asChild>
          <Link to="/settings/integrations">Set up integrations</Link>
        </Button>
      </EmptyContent>
    </Empty>
  )
}
