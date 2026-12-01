import { describe, expect, it, vi } from 'vitest'
import { onRestoredFromCache } from './use-reset-on-restore'

const pageshow = (persisted: boolean) => Object.assign(new Event('pageshow'), { persisted })

describe('onRestoredFromCache', () => {
  it('resets when the page comes back from the back/forward cache', () => {
    const target = new EventTarget()
    const reset = vi.fn()
    onRestoredFromCache(target, reset)
    target.dispatchEvent(pageshow(true))
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('leaves a freshly loaded page alone', () => {
    const target = new EventTarget()
    const reset = vi.fn()
    onRestoredFromCache(target, reset)
    target.dispatchEvent(pageshow(false))
    expect(reset).not.toHaveBeenCalled()
  })

  it('stops listening after cleanup', () => {
    const target = new EventTarget()
    const reset = vi.fn()
    onRestoredFromCache(target, reset)()
    target.dispatchEvent(pageshow(true))
    expect(reset).not.toHaveBeenCalled()
  })
})
