import { describe, expect, it } from 'vitest'
import { storeLink } from '../queries/reviews.js'
import { playReviewId } from './reply.js'

describe('replying to reviews', () => {
  it('finds the Play review id in the console link', () => {
    expect(playReviewId('https://play.google.com/console/developers/app/reviews?reviewId=gp%3AAOqpTOE-invented&corpus=PUBLIC')).toBe('gp:AOqpTOE-invented')
    expect(playReviewId(null)).toBeNull()
    expect(playReviewId('https://play.google.com/console/developers/app/reviews')).toBeNull()
  })

  it('links to the store page where a review is answered by hand', () => {
    expect(storeLink('app_store', '1234567890', null)).toBe('https://appstoreconnect.apple.com/apps/1234567890/distribution/activity/ios/ratingsResponses')
    expect(storeLink('app_store', null, null)).toBeNull()
    expect(storeLink('google_play', null, 'https://play.google.com/console/invented')).toBe('https://play.google.com/console/invented')
  })
})
