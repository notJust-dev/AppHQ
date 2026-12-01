import { useNavigate, useSearch } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useGrouping } from '@/hooks/use-grouping'
import { GROUPINGS, GROUPING_LABELS, allowedGroupings, defaultGrouping, type Grouping } from '@/lib/grouping'
import { resolveRange } from '@/lib/range'

/**
 * How the page's charts group their days, as a menu: by day, week, month or quarter, offering
 * only those that suit the range, and nothing when one does. The choice goes in the address,
 * like the range; choosing the range's default leaves it out, so the grouping then follows the
 * range.
 */
export function GroupingSwitch() {
  const search = useSearch({ from: '/_app' })
  const navigate = useNavigate()
  const current = useGrouping()
  const days = resolveRange(search).days
  const options = allowedGroupings(days)
  if (options.length < 2) return null

  const choose = (value: string) => {
    const by = GROUPINGS.find((each) => each === value)
    if (!by) return
    void navigate({
      // The current page, with only the grouping changed.
      to: '.',
      search: (previous) => ({ ...previous, by: by === defaultGrouping(days) ? undefined : by }),
    })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" aria-label={`Group charts by ${GROUPING_LABELS[current].toLowerCase()}`}>
          By {GROUPING_LABELS[current].toLowerCase()}
          <ChevronDown aria-hidden="true" className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuLabel>Group charts by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current} onValueChange={choose}>
          {options.map((by: Grouping) => (
            <DropdownMenuRadioItem key={by} value={by}>
              {GROUPING_LABELS[by]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
