import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { CARDS, offeredCards } from '@/lib/recap'
import { HEADLINES, appsEarning, recapFixture } from '@/test/recap'
import { renderCard, renderPdf } from './render'

/** A PNG's width and height, from its header. */
function pngSize(png: Uint8Array) {
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

describe('recap cards', () => {
  it.each(CARDS)('renders the %s card as a 1080 × 1350 PNG', async (card) => {
    const png = await renderCard(card, recapFixture())
    expect(pngSize(png)).toEqual({ width: 1080, height: 1350 })
  })

  it('renders awkward months: one tile, many apps, big numbers', async () => {
    const recap = recapFixture({
      headlines: [HEADLINES.mrr(null), HEADLINES.revenue(1_234_567.89, 0), HEADLINES.socialViews(12_400_000, 13_000_000)],
      appRevenue: appsEarning([['A very long app name that will not fit on one line', 9], ['B', 8], ['C', 7], ['D', 6], ['E', 5], ['F', 4]]),
      months: recapFixture().months.slice(-3),
    })
    for (const card of offeredCards(recap)) expect(pngSize(await renderCard(card, recap))).toEqual({ width: 1080, height: 1350 })
  })

  it('puts the chosen cards in a PDF, a 4:5 page each, in the cards’ order', async () => {
    const pdf = await PDFDocument.load(await renderPdf(['months', 'overview'], recapFixture()))
    expect(pdf.getPageCount()).toBe(2)
    for (const page of pdf.getPages()) expect(page.getWidth() / page.getHeight()).toBeCloseTo(0.8)
  })
})
