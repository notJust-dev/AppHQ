import { createFileRoute } from '@tanstack/react-router'
import { isCardId, offeredCards, pdfFileName } from '@/lib/recap'
import { renderPdf } from '@/server/recap/render'
import { PRIVATE_HEADERS, notFound, recapFor } from '@/server/recap/respond'

/**
 * Recap cards as one PDF, a 4:5 page each, `/recap/recap.pdf?month=YYYY-MM&cards=overview,funnel`:
 * LinkedIn takes a PDF as a carousel. The pages follow the cards' own order; `&names=hidden`
 * leaves the apps' names out. Only for a visitor with dashboard access, and only cards the
 * month's recap offers.
 */
export const Route = createFileRoute('/recap/recap.pdf')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const found = await recapFor(request)
        if ('refused' in found) return found.refused
        const offered = offeredCards(found.recap)
        const asked = (new URL(request.url).searchParams.get('cards') ?? offered.join(',')).split(',').filter(Boolean)
        if (asked.length === 0 || asked.some((card) => !isCardId(card) || !offered.includes(card))) return notFound()
        const pdf = await renderPdf(asked.filter(isCardId), found.recap)
        return new Response(pdf, {
          headers: {
            ...PRIVATE_HEADERS,
            'content-type': 'application/pdf',
            'content-disposition': `attachment; filename="${pdfFileName(found.recap.month)}"`,
          },
        })
      },
    },
  },
})
