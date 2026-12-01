import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { CalendarDays, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type { DateRange } from 'react-day-picker'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  DEFAULT_RANGE,
  RANGE_KEYS,
  RANGE_LABELS,
  dayCount,
  firstDay,
  lastDay,
  presetDates,
  resolveRange,
  type Dates,
} from '@/lib/range'

// The calendar works in the browser's own days; ranges are UTC dates. Both name the same day.
const toLocal = (iso: string) => {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year!, month! - 1, day!)
}
const toIso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const withYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`)

/** "Nov 3 – Nov 30", with the year when it isn't this one, or the span crosses a new year. */
export function formatSpan({ from, to }: Dates, now: Date = new Date()) {
  const thisYear = lastDay(now).slice(0, 4)
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${withYear.format(utc(from))} – ${withYear.format(utc(to))}`
  if (from === to) return to.startsWith(thisYear) ? monthDay.format(utc(to)) : withYear.format(utc(to))
  const end = to.startsWith(thisYear) ? monthDay.format(utc(to)) : withYear.format(utc(to))
  return `${monthDay.format(utc(from))} – ${end}`
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

/**
 * The date range of every dashboard page: a named range, or days chosen on the calendar. It
 * lives in the address, so a view can be bookmarked, shared and reloaded; named ranges are
 * links for that reason, and keep moving with the calendar when opened later.
 */
export function RangePicker() {
  const search = useSearch({ from: '/_app' })
  const range = resolveRange(search)
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DateRange | undefined>()

  const first = toLocal(firstDay())
  const last = toLocal(lastDay())
  const chosen: Dates | null = draft?.from ? { from: toIso(draft.from), to: toIso(draft.to ?? draft.from) } : null
  // Applying the days already shown would only turn a named range into fixed dates.
  const unchanged = chosen?.from === range.from && chosen.to === range.to

  const onOpenChange = (next: boolean) => {
    // Each opening starts from the days on the page.
    if (next) setDraft({ from: toLocal(range.from), to: toLocal(range.to) })
    setOpen(next)
  }

  const apply = () => {
    if (!chosen) return
    setOpen(false)
    void navigate({
      to: '.',
      // Chosen days win over a named range, which goes back to the default to stay out of the address.
      search: (previous) => ({ ...previous, range: DEFAULT_RANGE, from: chosen.from, to: chosen.to }),
    })
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="outline" aria-label={`Date range: ${range.preset ? `${RANGE_LABELS[range.preset]}, ` : ''}${formatSpan(range)}`}>
          <CalendarDays aria-hidden="true" />
          {/* A named range by its name; the page's description says its dates. */}
          {range.preset ? RANGE_LABELS[range.preset] : formatSpan(range)}
          <ChevronDown aria-hidden="true" className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)] p-0">
        <div className="flex flex-col sm:flex-row">
          <nav
            aria-label="Date ranges"
            className="flex flex-wrap gap-1 border-b p-2 sm:w-40 sm:flex-col sm:flex-nowrap sm:border-r sm:border-b-0"
          >
            {RANGE_KEYS.map((key) => {
              const dates = presetDates(key)
              const className =
                'rounded-md px-2.5 py-1.5 text-sm transition-colors data-[active=true]:bg-accent data-[active=true]:font-medium data-[active=true]:text-accent-foreground'
              // This month and year to date have no complete day on the 1st of the month or year.
              if (!dates) {
                return (
                  <span key={key} aria-disabled="true" title="No complete day yet" className={`${className} text-muted-foreground opacity-50`}>
                    {RANGE_LABELS[key]}
                  </span>
                )
              }
              return (
                <Link
                  key={key}
                  // The current page, with only the range changed.
                  to="."
                  search={(previous) => ({ ...previous, range: key, from: undefined, to: undefined })}
                  // Exact, so the default range's link, which names none, isn't current on another.
                  activeOptions={{ exact: true }}
                  data-active={key === range.preset}
                  title={formatSpan(dates)}
                  onClick={() => setOpen(false)}
                  className={`${className} hover:bg-muted`}
                >
                  {RANGE_LABELS[key]}
                </Link>
              )
            })}
          </nav>
          <div className="flex flex-col">
            <Calendar
              mode="range"
              selected={draft}
              onSelect={setDraft}
              resetOnSelect
              required
              numberOfMonths={isMobile ? 1 : 2}
              // The later month is the last one with data, so the days just chosen are in view.
              defaultMonth={draft?.to ?? last}
              startMonth={first}
              endMonth={last}
              disabled={[{ before: first }, { after: last }]}
              weekStartsOn={1}
              // Side by side, a neighbouring month's days would show each day twice.
              showOutsideDays={false}
              className="p-3"
            />
            <div className="flex flex-wrap items-center justify-end gap-2 border-t p-3">
              <p className="mr-auto text-sm text-muted-foreground" aria-live="polite">
                {chosen ? `${formatSpan(chosen)} · ${days(dayCount(chosen))}` : 'Pick the first day'}
              </p>
              <Button size="sm" onClick={apply} disabled={!chosen || unchanged}>
                Apply
              </Button>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
