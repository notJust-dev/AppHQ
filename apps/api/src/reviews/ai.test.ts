import { beforeEach, describe, expect, it, vi } from 'vitest'

const parse = vi.hoisted(() => vi.fn())
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    beta = { messages: { parse } }
  },
}))

const { draftReply } = await import('./ai.js')

const config = { apiKey: 'test-key-for-the-mocked-client', model: 'claude-opus-5-5', translationModel: 'claude-haiku-5-5' }
const review = { id: 'r1', rating: 2, title: 'Crashes', body: 'It closes when I open a note.', store: 'google_play' as const }

async function systemFor(instructions: { organization?: string | null; app?: string | null }) {
  await draftReply(config, { review, appName: 'Notewise', language: 'en', maxLength: 350, instructions })
  return parse.mock.lastCall?.[0].system as string
}

describe('draftReply', () => {
  beforeEach(() => {
    parse.mockReset()
    parse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: { reply: ' Sorry about that. ', language: 'en', translation: null } })
  })

  it('gives both sets of instructions, the app’s after, and says the app’s win', async () => {
    const system = await systemFor({ organization: 'Sign off as the team.', app: 'Sign off as the Notewise team.' })
    expect(system).toContain('From the developer, for every reply:\nSign off as the team.')
    expect(system.indexOf('for replies about Notewise')).toBeGreaterThan(system.indexOf('for every reply'))
    expect(system).toContain('disagree, follow the ones for Notewise.')
  })

  it('says nothing about disagreeing when only one set is given', async () => {
    expect(await systemFor({ organization: 'Sign off as the team.' })).not.toContain('disagree')
    expect(await systemFor({ app: 'Sign off as the Notewise team.' })).not.toContain('disagree')
  })
})
