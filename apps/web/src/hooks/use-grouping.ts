import { useSearch } from '@tanstack/react-router'
import { resolveGrouping, type Grouping } from '@/lib/grouping'
import { resolveRange } from '@/lib/range'

/** How this page's charts group their days: the choice in the address, if it suits the range. */
export function useGrouping(): Grouping {
  const search = useSearch({ from: '/_app' })
  return resolveGrouping(search.by, resolveRange(search).days)
}
