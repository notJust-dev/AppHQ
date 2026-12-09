import { Copy, Download, ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Private } from '@/components/Private'
import { SourceLogo } from '@/components/SourceLogo'
import { Stars } from '@/components/reviews/common'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { formatDay } from '@/lib/format'
import type { ReviewAlert } from '@/lib/queries'
import { alertKey, dismissAlert, useVisibleAlerts } from '@/lib/review-alerts'
import { alertCsv, alertReport, countryName, download, flag, languageName } from '@/lib/reviews'

/**
 * A banner for each app whose last week of reviews looks like an attack. Dismissing one also
 * clears the sign beside Reviews in the sidebar.
 */
export function AttackAlerts({ alerts }: { alerts: ReviewAlert[] }) {
  const visible = useVisibleAlerts(alerts)
  const [open, setOpen] = useState<ReviewAlert | null>(null)
  if (visible.length === 0) return null
  return (
    <>
      {visible.map((alert) => (
        <Alert key={alertKey(alert)} variant="warning">
          <ShieldAlert aria-hidden="true" />
          <AlertTitle>
            {alert.level === 'likely' ? 'Possible review attack on ' : 'Unusual reviews on '}
            <Private>{alert.appName}</Private>
          </AlertTitle>
          <AlertDescription>
            <p>
              {alert.signals[0]?.detail} {alert.signals.length > 1 && `And ${alert.signals.length - 1} more ${alert.signals.length === 2 ? 'sign' : 'signs'}.`}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setOpen(alert)}>
                See the evidence
              </Button>
              <Button size="sm" variant="ghost" onClick={() => dismissAlert(alert)}>
                Dismiss
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ))}
      <EvidenceDialog alert={open} onClose={() => setOpen(null)} />
    </>
  )
}

/** What was seen, the reviews behind it, and how to report it to each store. */
function EvidenceDialog({ alert, onClose }: { alert: ReviewAlert | null; onClose: () => void }) {
  const report = alert ? alertReport(alert) : ''
  const flagged = alert?.reviews.filter((review) => review.flagged) ?? []
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report)
      toast.success('Report copied.')
    } catch {
      toast.error('Could not copy. Select the text and copy it instead.')
    }
  }

  return (
    <Dialog open={alert !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        {alert && (
          <>
            <DialogHeader>
              <DialogTitle>
                {alert.level === 'likely' ? 'Possible review attack on ' : 'Unusual reviews on '}
                <Private>{alert.appName}</Private>
              </DialogTitle>
              <DialogDescription>
                {formatDay(alert.window.from)} to {formatDay(alert.window.to)}, against the {Math.round((Date.parse(alert.baseline.to) - Date.parse(alert.baseline.from)) / 86_400_000) + 1} days before.
                These are signs, not proof: a launch, a feature in the press or a prompt in the app can look the same.
              </DialogDescription>
            </DialogHeader>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">What stands out</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {alert.signals.map((signal) => (
                  <li key={signal.key}>{signal.detail}</li>
                ))}
              </ul>
            </section>

            <section className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">
                  {flagged.length} suspicious of {alert.counts.window} reviews this week
                </h3>
                <Button size="sm" variant="outline" onClick={() => download(`reviews-${alert.window.from}-${alert.window.to}.csv`, alertCsv(alert))}>
                  <Download aria-hidden="true" />
                  Download CSV
                </Button>
              </div>
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">
                {flagged.slice(0, 50).map((review) => (
                  <li key={review.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
                    <Stars rating={review.rating} />
                    <span data-private="" className="min-w-0 flex-1 truncate">
                      {[review.title, review.body !== review.title ? review.body : null].filter(Boolean).join(' · ') || 'No text'}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <SourceLogo source={review.store} decorative />{' '}
                      {review.country ? `${flag(review.country)} ${countryName(review.country)}` : review.language ? languageName(review.language) : ''}
                      {' · '}
                      {formatDay(review.createdAt.slice(0, 10))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">A report to send</h3>
                <Button size="sm" variant="outline" onClick={() => void copy()}>
                  <Copy aria-hidden="true" />
                  Copy
                </Button>
              </div>
              <Textarea readOnly value={report} rows={10} className="font-mono text-xs" data-private="" />
            </section>

            <section className="grid gap-3 text-sm">
              <h3 className="font-medium">Where to report it</h3>
              {alert.stores.includes('app_store') && (
                <div>
                  <p className="flex items-center gap-2 font-medium">
                    <SourceLogo source="app_store" decorative /> App Store <Badge variant="outline">AppHQ never reports for you</Badge>
                  </p>
                  <ol className="mt-1 list-decimal space-y-1 pl-5 text-muted-foreground">
                    <li>In App Store Connect, open the app, then Ratings and Reviews. On each suspicious review, use Report a Concern.</li>
                    <li>
                      For the whole wave, go to Contact Us in the developer account, choose the app, then Report a Concern, and send
                      the report above with the CSV attached.
                    </li>
                    <li>Keep replying to real reviews as usual, and don’t answer the fake ones in kind.</li>
                  </ol>
                </div>
              )}
              {alert.stores.includes('google_play') && (
                <div>
                  <p className="flex items-center gap-2 font-medium">
                    <SourceLogo source="google_play" decorative /> Google Play
                  </p>
                  <ol className="mt-1 list-decimal space-y-1 pl-5 text-muted-foreground">
                    <li>In the Play Console, open the app, then Ratings and reviews. On each suspicious review, open the menu and flag it.</li>
                    <li>For the whole wave, contact Play developer support from the Play Console’s Help, and send the report above with the CSV.</li>
                  </ol>
                </div>
              )}
              <p className="text-muted-foreground">
                Write it down now, while it is happening: the dates and the numbers above are what the stores ask for if the app is
                ever questioned.
              </p>
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
