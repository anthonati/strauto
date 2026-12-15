// Rule conditions in the builder, and the order rules run in.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Dashboard } from './Dashboard'
import { athlete, automation, dashboard, fakeApi, type ApiCall } from '../test/fakeApi'
import type { AutomationDefinition } from '../lib/api'

const echoSaves = (call: ApiCall) => {
  if (call.path !== 'automation' || call.method === 'GET') return undefined
  const rule = call.body as AutomationDefinition
  return { status: call.method === 'POST' ? 201 : 200, body: { ...rule, id: rule.id || 99 } }
}

async function renderDashboard(...handlers: Parameters<typeof fakeApi>) {
  const api = fakeApi(...handlers, echoSaves)
  render(<Dashboard athlete={athlete} onDisconnect={vi.fn()} />)
  await waitFor(() => expect(screen.queryByText('Loading your automations…')).not.toBeInTheDocument())
  return { ...api, user: userEvent.setup() }
}

const writes = (calls: ApiCall[]) => calls.filter((call) => call.method !== 'GET')
const review = () => screen.getByText(/^When /)
const headings = () => screen.getAllByRole('article').map((card) => within(card).getByRole('heading').textContent)

async function addCondition(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.selectOptions(screen.getByLabelText('Condition to add'), screen.getByRole('option', { name: label }))
  await user.click(screen.getByRole('button', { name: 'Add condition' }))
}

describe('rule conditions', () => {
  it('builds a rule that only acts on weekday morning rides', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    await user.type(screen.getByLabelText('Automation name'), 'Commutes')
    await user.selectOptions(screen.getByLabelText('Activity type is'), 'Ride')
    await user.selectOptions(screen.getByLabelText('Perform this action'), 'mark_commute')
    expect(screen.getByText('No conditions: every matching activity type is changed.')).toBeInTheDocument()

    await addCondition(user, 'Day of the week')
    await user.click(screen.getByRole('checkbox', { name: 'Friday' }))
    await addCondition(user, 'Start time')
    await user.clear(screen.getByLabelText('Starts before'))
    await user.type(screen.getByLabelText('Starts before'), '09:30')
    await addCondition(user, 'Distance at most')
    const distance = screen.getByLabelText('Distance at most (miles)')
    await user.clear(distance)
    await user.type(distance, '12.5')
    // Each kind can be added once.
    expect(within(screen.getByLabelText('Condition to add')).queryByRole('option', { name: 'Day of the week' })).not.toBeInTheDocument()

    expect(review()).toHaveTextContent('When a new ride activity is uploaded and it starts on Monday, Tuesday, Wednesday and Thursday, it starts between 06:00 and 09:30 and it is at most 12.5 miles, mark it as a commute.')
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    expect(writes(calls)).toEqual([{ method: 'POST', path: 'automation', body: {
      id: 0, name: 'Commutes', rule_type: 'mark_commute', sport_type: 'Ride', action_value: '', enabled: true,
      conditions: [
        { field: 'weekday', op: 'in', value: [1, 2, 3, 4] },
        { field: 'start_time', op: 'between', value: ['06:00', '09:30'] },
        { field: 'distance', op: 'lte', value: 12.5 },
      ],
    } }])
    const chips = within(await screen.findByRole('article', { name: 'Commutes' })).getByRole('list', { name: 'Only when' })
    expect(within(chips).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Mon, Tue, Wed, Thu', 'Starts 06:00–09:30', 'Up to 12.5 miles'])
  })

  it('explains a condition that can’t be saved and blocks saving', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    await user.type(screen.getByLabelText('Automation name'), 'Long runs')
    const create = screen.getByRole('button', { name: 'Create automation' })

    await addCondition(user, 'Distance at least')
    const least = screen.getByLabelText('Distance at least (miles)')
    await user.clear(least)
    await user.type(least, '1.234')
    expect(screen.getByText('Enter miles from 0.01 to 1,000, with up to two decimals.')).toBeInTheDocument()
    expect(least).toHaveAccessibleDescription('Enter miles from 0.01 to 1,000, with up to two decimals.')
    expect(create).toBeDisabled()

    await user.clear(least)
    await user.type(least, '20')
    await addCondition(user, 'Distance at most')
    expect(screen.getByText('The most can’t be less than the least.')).toBeInTheDocument()
    expect(create).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Remove distance at most condition' }))
    await addCondition(user, 'Device name')
    expect(screen.getByText('Enter part of the device name.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Device name'), ' Forerunner ')
    await addCondition(user, 'Trainer activity')
    await user.selectOptions(screen.getByLabelText('Trainer activity'), 'No')
    expect(create).toBeEnabled()
    await user.click(create)
    expect((writes(calls)[0].body as AutomationDefinition).conditions).toEqual([
      { field: 'distance', op: 'gte', value: 20 },
      { field: 'device_name', op: 'contains', value: 'Forerunner' },
      { field: 'trainer', op: 'is', value: false },
    ])
  })

  it('keeps a rule’s conditions when pausing or editing it', async () => {
    const conditions = [{ field: 'moving_time', op: 'gte', value: 45 }] as AutomationDefinition['conditions']
    const { calls, user } = await renderDashboard((call) => call.method === 'GET' && call.path === 'automation'
      ? { status: 200, body: dashboard({ automations: [automation({ conditions })] }) } : undefined)
    expect(screen.getByText('45 minutes or more')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Pause Mute weight training' }))
    await user.click(screen.getByRole('button', { name: 'Edit Mute weight training' }))
    expect(screen.getByLabelText('Moving time at least (minutes)')).toHaveValue(45)
    await user.click(screen.getByRole('button', { name: 'Remove moving time at least condition' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(writes(calls).map((call) => (call.body as AutomationDefinition).conditions)).toEqual([conditions, []])
  })

  it('says when a rule skipped an activity because of its conditions', async () => {
    await renderDashboard((call) => call.method === 'GET' && call.path === 'automation' ? { status: 200, body: dashboard({ recent_runs: [
      { automation_id: 1, automation_name: 'Mute weight training', activity_id: 5, outcome: 'skipped', last_run_at: '2026-12-09T10:00:00Z', checked: true, updated: false,
        rule_type: 'mute_activity', rule_sport_type: 'WeightTraining', activity_name: 'Short lift', activity_sport_type: 'WeightTraining', skip_reason: 'condition_mismatch' },
      { automation_id: 1, automation_name: 'Mute weight training', activity_id: 6, outcome: 'skipped', last_run_at: '2026-12-09T09:00:00Z', checked: true, updated: false,
        rule_type: 'mute_activity', rule_sport_type: 'WeightTraining', activity_name: 'Gym', activity_sport_type: 'WeightTraining', skip_reason: 'overridden' },
    ] }) } : undefined)
    expect(screen.getByText('Conditions not met')).toBeInTheDocument()
    expect(screen.getByText('An earlier rule took priority')).toBeInTheDocument()
  })
})

describe('rule order', () => {
  const three = dashboard({ automations: [automation({ id: 1, name: 'First' }), automation({ id: 2, name: 'Second' }), automation({ id: 3, name: 'Third' })] })
  const listed = (call: ApiCall) => call.method === 'GET' && call.path === 'automation' ? { status: 200, body: three } : undefined

  it('moves a rule and saves the new order', async () => {
    const { calls, user } = await renderDashboard(listed, (call) => call.path === 'automation_order' ? { status: 204 } : undefined)
    expect(screen.getByText('Rules run in this order. If two change the same thing, the first one wins.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move First up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move Third down' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Move Third up' }))
    expect(await screen.findByText('Third moved up.')).toBeInTheDocument()
    expect(headings()).toEqual(['First', 'Third', 'Second'])
    await user.click(screen.getByRole('button', { name: 'Move First down' }))
    expect(await screen.findByText('First moved down.')).toBeInTheDocument()
    expect(headings()).toEqual(['Third', 'First', 'Second'])
    expect(writes(calls)).toEqual([
      { method: 'PUT', path: 'automation_order', body: { ids: [1, 3, 2] } },
      { method: 'PUT', path: 'automation_order', body: { ids: [3, 1, 2] } },
    ])
  })

  it('puts the rules back when the order could not be saved', async () => {
    const { user } = await renderDashboard(listed, (call) => call.path === 'automation_order' ? { status: 409 } : undefined)
    await user.click(screen.getByRole('button', { name: 'Move Second up' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your automations changed in another window. Refresh to see the latest list.')
    expect(headings()).toEqual(['First', 'Second', 'Third'])
  })

  it('offers no ordering for a single rule', async () => {
    await renderDashboard()
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument()
    expect(screen.queryByText(/Rules run in this order/)).not.toBeInTheDocument()
  })
})
