import { useQuery } from '@tanstack/react-query'
import { MessageCircleHeart } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getAccountFn } from '@/fns/account'
import { openFeedbackForm, useFeedbackAvailable } from '@/lib/feedback'

/**
 * "Feedback" at the right of each page's top bar, shown only while error reporting is on.
 * Feedback goes with the email of the account the person signed in with; signed in with the
 * dashboard password, there is none and the form asks.
 */
export function FeedbackButton() {
  const available = useFeedbackAvailable()
  const { data: email = null } = useQuery({
    queryKey: ['feedback-email'],
    queryFn: async () => (await getAccountFn()).account?.email ?? null,
    enabled: available,
    staleTime: Infinity,
  })
  if (!available) return null
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Send feedback"
      title="Send feedback"
      className="text-muted-foreground"
      onClick={() => void openFeedbackForm(email)}
    >
      <MessageCircleHeart />
      {/* A phone's bar is full with the switcher and the page name: the icon alone there. */}
      <span className="hidden sm:inline">Feedback</span>
    </Button>
  )
}
