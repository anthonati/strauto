import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dashboard } from './Dashboard'
import { athlete, automation, dashboard, fakeApi, type ApiCall } from '../test/fakeApi'
import type { AutomationDefinition, RecentRun } from '../lib/api'

const run = (overrides: Partial<RecentRun> = {}): RecentRun => ({
  automation_id: 1, automation_name: 'Mute weight training', activity_id: 900, outcome: 'skipped',
  last_run_at: '2026-12-09T10:00:00Z', checked: true, updated: false, rule_type: 'mute_activity',
  rule_sport_type: 'WeightTraining', activity_name: 'Lunch Run', activity_sport_type: 'Run', skip_reason: 'sport_mismatch', ...overrides,
})

// Saves echo the definition back, with a new ID for created rules.
const echoSaves = (call: ApiCall) => {
  if (call.path !== 'automation' || call.method === 'GET') return undefined
  if (call.method === 'DELETE') return { status: 204 }
  const rule = call.body as AutomationDefinition
  return { status: call.method === 'POST' ? 201 : 200, body: { ...rule, id: rule.id || 99 } }
}

async function renderDashboard(...handlers: Parameters<typeof fakeApi>) {
  const api = fakeApi(...handlers, echoSaves)
  const onDisconnect = vi.fn()
  render(<Dashboard athlete={athlete} onDisconnect={onDisconnect} />)
  await screen.findByRole('heading', { name: 'Mute weight training' }).catch(() => undefined)
  await waitFor(() => expect(screen.queryByText('Loading your automations…')).not.toBeInTheDocument())
  return { ...api, onDisconnect, user: userEvent.setup() }
}

const writes = (calls: ApiCall[]) => calls.filter((call) => call.method !== 'GET')
const card = (name: string) => screen.getByRole('heading', { name }).closest('article') as HTMLElement

describe('Dashboard', () => {
  afterEach(() => vi.useRealTimers())

  it('shows each rule with its counts, the totals and recent runs', async () => {
    await renderDashboard((call) => call.path === 'automation' && call.method === 'GET' ? { status: 200, body: dashboard({
      automations: [automation(), automation({ id: 2, name: 'Tag rides', rule_type: 'mark_commute', sport_type: 'Ride', enabled: false, activities_checked: 5, activities_updated: 2, failed_activities: 0 })],
      recent_runs: [run(), run({ activity_id: 901, outcome: 'applied', activity_name: 'Morning Lift', activity_sport_type: 'WeightTraining', skip_reason: null })],
    }) } : undefined)

    const mute = card('Mute weight training')
    expect(within(mute).getByText('Active')).toBeInTheDocument()
    expect(within(mute).getByText('Weight training')).toBeInTheDocument()
    expect(within(mute).getByText('Mute in feeds')).toBeInTheDocument()
    expect(within(mute).getByText('42')).toBeInTheDocument()
    expect(within(mute).getByText(/1 activity has a failed attempt/)).toBeInTheDocument()
    expect(within(card('Tag rides')).getByText('Paused')).toBeInTheDocument()

    const totals = screen.getByText('Rule checks').closest('dl') as HTMLElement
    expect(within(totals).getByText('Active rules').nextSibling).toHaveTextContent('1')
    expect(within(totals).getByText('Rule checks').nextSibling).toHaveTextContent('47')
    expect(within(totals).getByText('Confirmed updates').nextSibling).toHaveTextContent('40')
    expect(within(totals).getByText('Failed activity runs').nextSibling).toHaveTextContent('1')
    expect(screen.getByText('1 active · 1 paused')).toBeInTheDocument()

    const runs = within(screen.getByRole('region', { name: 'Recent runs' })).getAllByRole('listitem')
    expect(runs[0]).toHaveTextContent('Lunch Run')
    expect(runs[0]).toHaveTextContent('Not weight training')
    expect(runs[1]).toHaveTextContent('Morning Lift')
    expect(runs[1]).toHaveTextContent('Updated')
    expect(within(runs[0]).getByRole('link', { name: 'View on Strava' })).toHaveAttribute('href', 'https://www.strava.com/activities/900')
  })

  it('creates a rename rule from the builder', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    expect(screen.getByRole('heading', { name: 'New automation' })).toBeInTheDocument()
    const create = screen.getByRole('button', { name: 'Create automation' })

    await user.type(screen.getByLabelText('Automation name'), '  Name my runs ')
    await user.selectOptions(screen.getByLabelText('Activity type is'), 'Run')
    await user.selectOptions(screen.getByLabelText('Perform this action'), 'rename_activity')
    // A rename needs a title before it can be saved.
    expect(create).toBeDisabled()
    await user.type(screen.getByLabelText('New activity title'), 'Easy run')
    expect(screen.getByText('When a new run activity is uploaded, rename it to “Easy run”.')).toBeInTheDocument()
    await user.click(create)

    expect(writes(calls)).toEqual([{ method: 'POST', path: 'automation', body: {
      id: 0, name: 'Name my runs', rule_type: 'rename_activity', sport_type: 'Run', action_value: 'Easy run', conditions: [], enabled: true,
    } }])
    expect(await screen.findByText('Name my runs saved and active.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'New automation' })).not.toBeInTheDocument()
    expect(within(card('Name my runs')).getByText('Rename to “Easy run”')).toBeInTheDocument()
  })

  it('needs a name before creating, and can save a rule paused', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    expect(screen.getByRole('button', { name: 'Create automation' })).toBeDisabled()
    await user.type(screen.getByLabelText('Automation name'), 'Quiet rides')
    await user.selectOptions(screen.getByLabelText('Activity type is'), 'Ride')
    await user.click(screen.getByRole('checkbox', { name: /Enable this automation/ }))
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    expect(writes(calls)[0].body).toMatchObject({ name: 'Quiet rides', rule_type: 'mute_activity', sport_type: 'Ride', enabled: false })
    expect(await screen.findByText('Quiet rides saved paused.')).toBeInTheDocument()
    expect(within(card('Quiet rides')).getByText('Paused')).toBeInTheDocument()
  })

  it('edits a rule', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Edit Mute weight training' }))
    expect(screen.getByRole('heading', { name: 'Edit automation' })).toBeInTheDocument()
    const name = screen.getByLabelText('Automation name')
    expect(name).toHaveValue('Mute weight training')
    await user.clear(name)
    await user.type(name, 'Quiet yoga')
    await user.selectOptions(screen.getByLabelText('Activity type is'), 'Yoga')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(writes(calls)).toEqual([{ method: 'PATCH', path: 'automation', body: {
      id: 1, name: 'Quiet yoga', rule_type: 'mute_activity', sport_type: 'Yoga', action_value: '', conditions: [], enabled: true,
    } }])
    expect(await screen.findByText('Quiet yoga saved and active.')).toBeInTheDocument()
    // Counts survive an edit.
    expect(within(card('Quiet yoga')).getByText('42')).toBeInTheDocument()
  })

  it('cancels an edit without saving', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Edit Mute weight training' }))
    await user.type(screen.getByLabelText('Automation name'), ' changed')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('heading', { name: 'Edit automation' })).not.toBeInTheDocument()
    expect(card('Mute weight training')).toBeInTheDocument()
    expect(writes(calls)).toEqual([])
  })

  it('pauses and resumes a rule', async () => {
    const { calls, user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Pause Mute weight training' }))
    expect(await within(card('Mute weight training')).findByText('Paused')).toBeInTheDocument()
    expect(await screen.findByText('Mute weight training saved paused.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resume Mute weight training' }))
    expect(await within(card('Mute weight training')).findByText('Active')).toBeInTheDocument()
    expect(writes(calls).map((call) => [call.method, (call.body as AutomationDefinition).enabled])).toEqual([['PATCH', false], ['PATCH', true]])
  })

  it('deletes a rule and its recent runs only after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const { calls, user } = await renderDashboard((call) => call.path === 'automation' && call.method === 'GET'
      ? { status: 200, body: dashboard({ recent_runs: [run()] }) } : undefined)
    await user.click(screen.getByRole('button', { name: 'Delete Mute weight training' }))
    expect(writes(calls)).toEqual([])
    expect(card('Mute weight training')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete Mute weight training' }))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Delete “Mute weight training” and its run history?'))
    expect(writes(calls)).toEqual([{ method: 'DELETE', path: 'automation', body: { id: 1 } }])
    expect(await screen.findByText('Mute weight training deleted.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Mute weight training' })).not.toBeInTheDocument()
    expect(screen.queryByText('Lunch Run')).not.toBeInTheDocument()
    expect(screen.getByText('A little less work after your workout.')).toBeInTheDocument()
  })

  it('keeps the builder open and explains a rejected save', async () => {
    const { user } = await renderDashboard((call) => call.method === 'POST' && call.path === 'automation' ? { status: 422 } : undefined)
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    await user.type(screen.getByLabelText('Automation name'), 'Overlap')
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You can save up to 10 automations')
    expect(screen.getByRole('heading', { name: 'New automation' })).toBeInTheDocument()
    expect(screen.getByLabelText('Automation name')).toHaveValue('Overlap')
  })

  it('starts a rule from a template', async () => {
    const { user } = await renderDashboard()
    await user.click(screen.getByRole('button', { name: /Name your runs/ }))
    expect(screen.getByLabelText('Automation name')).toHaveValue('Name my runs')
    expect(screen.getByLabelText('Activity type is')).toHaveValue('Run')
    expect(screen.getByLabelText('Perform this action')).toHaveValue('rename_activity')
    expect(screen.getByLabelText('New activity title')).toHaveValue('Time for a run')
  })

  it('stops adding rules at the limit', async () => {
    await renderDashboard((call) => call.path === 'automation' && call.method === 'GET'
      ? { status: 200, body: dashboard({ automations: Array.from({ length: 10 }, (_, i) => automation({ id: i + 1, name: `Rule ${i + 1}`, enabled: false })) }) } : undefined)
    expect(screen.getByRole('button', { name: 'Add automation' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Name your runs/ })).toBeDisabled()
    expect(screen.getByText('You have reached the limit of 10 automations. Delete one to make room for a new rule.')).toBeInTheDocument()
  })

  it('lets rules be saved only paused while processing is being set up', async () => {
    const { calls, user } = await renderDashboard((call) => call.path === 'automation' && call.method === 'GET'
      ? { status: 200, body: dashboard({ automation_configured: false, automations: [automation({ enabled: false })] }) } : undefined)
    expect(within(card('Mute weight training')).getByText('Setup pending')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume Mute weight training' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Add automation' }))
    const enable = screen.getByRole('checkbox', { name: /Enable this automation/ })
    expect(enable).not.toBeChecked()
    expect(enable).toBeDisabled()
    expect(screen.getByText('Automatic processing is still being set up. Save this rule paused for now.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Automation name'), 'Later')
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    expect(writes(calls)[0].body).toMatchObject({ name: 'Later', enabled: false })
  })

  it('invites a first rule when there are none', async () => {
    await renderDashboard((call) => call.path === 'automation' && call.method === 'GET' ? { status: 200, body: dashboard({ automations: [] }) } : undefined)
    expect(screen.getByText('A little less work after your workout.')).toBeInTheDocument()
    expect(screen.getByText('No runs yet. New uploads will appear here after an active rule checks them.')).toBeInTheDocument()
  })

  it('recovers from a failed load with Refresh history', async () => {
    let failures = 1
    const { user } = await renderDashboard((call) => call.path === 'automation' && call.method === 'GET' && failures-- > 0 ? { status: 502 } : undefined)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load automations. The request failed. Please try again.')
    expect(screen.getByRole('button', { name: 'Add automation' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Refresh history' }))
    expect(await screen.findByRole('heading', { name: 'Mute weight training' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add automation' })).toBeEnabled()
  })

  it('refreshes counts every 30 seconds while open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let checked = 42
    const { calls } = await renderDashboard((call) => call.path === 'automation' && call.method === 'GET'
      ? { status: 200, body: dashboard({ automations: [automation({ activities_checked: checked })] }) } : undefined)
    checked = 43
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(await within(card('Mute weight training')).findByText('43')).toBeInTheDocument()
    expect(calls.filter((call) => call.path === 'automation')).toHaveLength(2)
  })

  it('disconnects Strava', async () => {
    const { calls, onDisconnect, user } = await renderDashboard((call) => call.path === 'disconnect' ? { status: 204 } : undefined)
    await user.click(screen.getByRole('button', { name: 'Disconnect Strava' }))
    expect(writes(calls)).toEqual([{ method: 'POST', path: 'disconnect', body: undefined }])
    await waitFor(() => expect(onDisconnect).toHaveBeenCalledOnce())
  })

  it('stays signed in and explains a failed disconnect', async () => {
    const { onDisconnect, user } = await renderDashboard((call) => call.path === 'disconnect' ? { status: 502 } : undefined)
    await user.click(screen.getByRole('button', { name: 'Disconnect Strava' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The request failed. Please try again.')
    expect(onDisconnect).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Disconnect Strava' })).toBeEnabled()
  })
})
