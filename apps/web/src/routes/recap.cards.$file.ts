import { createFileRoute } from '@tanstack/react-router'
import { cardFileName, isCardId, offeredCards } from '@/lib/recap'
import { renderCard } from '@/server/recap/render'
import { PRIVATE_HEADERS, notFound, recapFor } from '@/server/recap/respond'

/**
 * One recap card as a PNG, `/recap/cards/<card>.png?month=YYYY-MM`, for the Recap page's
 * previews, copies and downloads; `&names=hidden` leaves the apps' names out. Only for a visitor
 * with dashboard access, and only a card the month's recap offers.
 */
export const Route = createFileRoute('/recap/cards/$file')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const card = /^([a-z]+)\.png$/.exec(params.file)?.[1]
        // The access check comes first, so a stranger learns nothing, not even which cards exist.
        const found = await recapFor(request)
        if ('refused' in found) return found.refused
        if (!card || !isCardId(card) || !offeredCards(found.recap).includes(card)) return notFound()
        const png = await renderCard(card, found.recap)
        return new Response(png, {
          headers: {
            ...PRIVATE_HEADERS,
            'content-type': 'image/png',
            'content-disposition': `inline; filename="${cardFileName(card, found.recap.month)}"`,
          },
        })
      },
    },
  },
})
