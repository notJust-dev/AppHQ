import { Resvg } from '@resvg/resvg-js'
import { PDFDocument } from 'pdf-lib'
import satori from 'satori'
import { CARDS, monthTitle, type CardId, type Recap } from '@/lib/recap'
import { CARD_HEIGHT, CARD_WIDTH, cardElement } from './cards'
import { cardFonts } from './fonts'

/**
 * Turns a recap card into a PNG: Satori lays it out as SVG with the text as outlines, resvg
 * draws that. Pure: the same card and recap give the same image, with nothing read but the
 * fonts bundled with the server.
 */
export async function renderCard(card: CardId, recap: Recap): Promise<Uint8Array<ArrayBuffer>> {
  const svg = await satori(cardElement(card, recap), { width: CARD_WIDTH, height: CARD_HEIGHT, fonts: cardFonts() })
  // Satori has turned every letter into a path, so resvg needs no fonts of its own.
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: CARD_WIDTH }, font: { loadSystemFonts: false } }).render().asPng()
  return new Uint8Array(png)
}

/** A PDF page per card, 4:5 like the cards: 6 × 7.5 inches. */
const PAGE = { width: 432, height: 540 }

/** The cards as one PDF, a page each, always in the cards' own order. For LinkedIn. */
export async function renderPdf(cards: CardId[], recap: Recap): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`${monthTitle(recap.month)} recap`)
  pdf.setCreator('AppHQ (apphq.io)')
  pdf.setProducer('AppHQ')
  for (const card of CARDS.filter((each) => cards.includes(each))) {
    const image = await pdf.embedPng(await renderCard(card, recap))
    pdf.addPage([PAGE.width, PAGE.height]).drawImage(image, { x: 0, y: 0, ...PAGE })
  }
  return new Uint8Array(await pdf.save())
}
