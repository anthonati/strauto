import { describe, expect, it } from 'vitest'
import { deleteAutomation, disconnect, getAutomationStats, getMe, saveAutomation } from './api'
import { fakeApi } from '../test/fakeApi'

const rule = { id: 0, name: 'Mute', rule_type: 'mute_activity' as const, sport_type: 'Run', action_value: '', enabled: true }

describe('API client', () => {
  it('creates new rules with POST and edits saved ones with PATCH', async () => {
    const { calls } = fakeApi((call) => call.path === 'automation' ? { status: 200, body: { ...rule, id: 3 } } : undefined)
    await saveAutomation(rule)
    await saveAutomation({ ...rule, id: 3 })
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST automation', 'PATCH automation'])
    expect(calls[0].body).toEqual(rule)
  })

  it('deletes by ID and disconnects with POST', async () => {
    const { calls } = fakeApi(() => ({ status: 204 }))
    await expect(deleteAutomation(3)).resolves.toBeUndefined()
    await expect(disconnect()).resolves.toBeUndefined()
    expect(calls).toEqual([{ method: 'DELETE', path: 'automation', body: { id: 3 } }, { method: 'POST', path: 'disconnect', body: undefined }])
  })

  it('asks for stats in the browser time zone', async () => {
    const { calls } = fakeApi()
    await getAutomationStats('7d', 'Europe/Berlin')
    expect(calls[0].path).toBe('automation_stats?range=7d&tz=Europe%2FBerlin')
  })

  it.each([
    [401, '', 'not connected'],
    [409, '', 'An enabled automation already performs this action for the same activity type. Pause it or choose a different activity type.'],
    [422, '', 'You can save up to 10 automations. Delete one before adding another.'],
    [404, '', 'This automation no longer exists. Refresh to see the latest list.'],
    [400, '', 'Check the automation fields, or refresh the page if you have an older version open.'],
    [403, '', 'Strauto can’t see your gear yet. Connect your gear, then try again.'],
    [503, 'automation is not configured\n', 'Automatic processing is still being set up. You can save your automation paused.'],
    [503, 'Strauto is not configured', 'Strauto is not configured yet.'],
    [502, '', 'The request failed. Please try again.'],
  ])('explains a %i response', async (status, body, message) => {
    fakeApi(() => ({ status, body }))
    await expect(getMe()).rejects.toThrow(message)
  })
})
