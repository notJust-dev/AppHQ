import type { ReviewAlert } from '@/lib/queries'

const regions = new Intl.DisplayNames(['en'], { type: 'region' })
const languages = new Intl.DisplayNames(['en'], { type: 'language' })

/** A country's name from its ISO 3166-1 alpha-2 code, e.g. DE is Germany. */
export function countryName(code: string): string {
  try {
    return regions.of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

/** A language's name from its tag, e.g. pt-BR is Brazilian Portuguese. */
export function languageName(tag: string): string {
  try {
    return languages.of(tag) ?? tag
  } catch {
    return tag
  }
}

/** The flag emoji of a country code, or nothing for one that isn't two letters. */
export function flag(code: string): string {
  if (!/^[a-z]{2}$/i.test(code)) return ''
  return String.fromCodePoint(...[...code.toUpperCase()].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65))
}

/** One CSV field, quoted when it has to be. */
const field = (value: string | number | boolean | null | undefined) => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** The alert's reviews as CSV, to attach to a report. */
export function alertCsv(alert: ReviewAlert): string {
  const header = ['created_at', 'store', 'rating', 'title', 'text', 'reviewer', 'country', 'language', 'app_version', 'suspicious', 'review_id']
  const rows = alert.reviews.map((review) => [
    review.createdAt,
    review.store === 'app_store' ? 'App Store' : 'Google Play',
    review.rating,
    review.title,
    review.body,
    review.author,
    review.country,
    review.language,
    review.appVersion,
    review.flagged ? 'yes' : 'no',
    review.id,
  ])
  return [header, ...rows].map((row) => row.map(field).join(',')).join('\r\n') + '\r\n'
}

/** Starts a download of text as a file, in the browser. */
export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * A report to send to the store, in the developer's voice, with the numbers that matter. It is
 * a draft for the person to read and send themselves: AppHQ never reports anything.
 */
export function alertReport(alert: ReviewAlert): string {
  const direction =
    alert.direction === 'positive'
      ? 'a sudden wave of 5-star reviews that we did not ask for and did not buy'
      : alert.direction === 'negative'
        ? 'a sudden wave of 1-star reviews that do not match how people use the app'
        : 'an unusual wave of reviews that does not match how people use the app'
  const lines = [
    `Subject: Suspected review manipulation on ${alert.appName}, not by us`,
    '',
    'Hello,',
    '',
    `We are the developers of ${alert.appName}. Between ${alert.window.from} and ${alert.window.to}, the app received ${direction}. ` +
      'We have not run any incentive, review exchange or paid review service, and we believe a third party is behind it, ' +
      'possibly to get the app penalised or removed. We are reporting it before anything else happens.',
    '',
    'What we see:',
    ...alert.signals.map((signal) => `- ${signal.detail}`),
    '',
    `${alert.flaggedCount} of the ${alert.counts.window} reviews in that week look suspicious; the attached CSV lists every review of the week with the suspicious ones marked.`,
    '',
    'Please look into these reviews and remove the ones that break your rules. We are glad to help with anything you need.',
    '',
    'Thank you,',
    '[Your name]',
    '[Your developer account and app ID]',
  ]
  return lines.join('\n')
}
