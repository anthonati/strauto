// The sport type, trainer and gear actions in the rule builder.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dashboard } from './Dashboard'
import { athlete, automation, dashboard, fakeApi, type ApiCall } from '../test/fakeApi'
import type { AutomationDefinition, GearList } from '../lib/api'

const gear: GearList = {
  access: true,
  gear: [
    { id: 'b1', name: 'Road bike', kind: 'bike', primary: true, retired: false },
    { id: 'b2', name: 'Old hybrid', kind: 'bike', primary: false, retired: true },
    { id: 'g7', name: 'Pegasus', kind: 'shoe', primary: true, retired: false },
  ],
}

// Saves echo the definition back with a new ID and, for gear, the server's label.
const echoSaves = (call: ApiCall) => {
  if (call.path !== 'automation' || call.method === 'GET') return undefined
  const rule = call.body as AutomationDefinition
  const label = rule.rule_type === 'set_gear' ? gear.gear.find((item) => item.id === rule.action_value)?.name ?? '' : ''
  return { status: call.method === 'POST' ? 201 : 200, body: { ...rule, id: rule.id || 99, action_label: label } }
}
const gearReply = (reply: { status: number; body?: unknown }) => (call: ApiCall) => call.path === 'gear' ? reply : undefined

async function renderDashboard(...handlers: Parameters<typeof fakeApi>) {
  const api = fakeApi(...handlers, echoSaves)
  render(<Dashboard athlete={athlete} onDisconnect={vi.fn()} />)
  await waitFor(() => expect(screen.queryByText('Loading your automations…')).not.toBeInTheDocument())
  return { ...api, user: userEvent.setup() }
}

const writes = (calls: ApiCall[]) => calls.filter((call) => call.method !== 'GET')
const card = (name: string) => screen.getByRole('heading', { name }).closest('article') as HTMLElement
const review = () => screen.getByText(/^When /)

async function startRule(user: ReturnType<typeof userEvent.setup>, name: string, sport: string, action: string) {
  await user.click(screen.getByRole('button', { name: 'Add automation' }))
  await user.type(screen.getByLabelText('Automation name'), name)
  await user.selectOptions(screen.getByLabelText('Activity type is'), sport)
  await user.selectOptions(screen.getByLabelText('Perform this action'), action)
}

describe('new actions', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('changes the sport type, and refuses changing a sport to itself', async () => {
    const { calls, user } = await renderDashboard()
    await startRule(user, 'Indoor rides', 'Ride', 'set_sport_type')
    const create = screen.getByRole('button', { name: 'Create automation' })
    expect(create).toBeDisabled()
    const target = screen.getByLabelText('Change the sport type to')
    expect(within(target).queryByRole('option', { name: 'Any activity' })).not.toBeInTheDocument()

    await user.selectOptions(target, 'Ride')
    expect(screen.getByText('Choose a different sport from the one this automation checks for.')).toBeInTheDocument()
    expect(create).toBeDisabled()

    await user.selectOptions(target, 'VirtualRide')
    expect(review()).toHaveTextContent('When a new ride activity is uploaded, change its sport type to virtual ride.')
    await user.click(create)
    expect(writes(calls)).toEqual([{ method: 'POST', path: 'automation', body: {
      id: 0, name: 'Indoor rides', rule_type: 'set_sport_type', sport_type: 'Ride', action_value: 'VirtualRide', conditions: [], enabled: true,
    } }])
    expect(within(await screen.findByRole('article', { name: 'Indoor rides' })).getByText('Change to virtual ride')).toBeInTheDocument()
  })

  it('marks activities as trainer activities', async () => {
    const { calls, user } = await renderDashboard()
    await startRule(user, 'Trainer rides', 'VirtualRide', 'mark_trainer')
    expect(review()).toHaveTextContent('When a new virtual ride activity is uploaded, mark it as a trainer activity.')
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    expect(writes(calls)[0].body).toMatchObject({ rule_type: 'mark_trainer', sport_type: 'VirtualRide', action_value: '' })
    expect(within(await screen.findByRole('article', { name: 'Trainer rides' })).getByText('Mark as trainer')).toBeInTheDocument()
  })

  it('asks for gear access before listing gear', async () => {
    const { calls, user } = await renderDashboard(gearReply({ status: 200, body: { access: false, gear: [] } }))
    await startRule(user, 'Road bike', 'Ride', 'set_gear')
    const connect = await screen.findByRole('link', { name: 'Connect your gear' })
    expect(connect).toHaveAttribute('href', '/api/auth_start?access=gear')
    expect(screen.getByRole('button', { name: 'Create automation' })).toBeDisabled()
    expect(writes(calls)).toEqual([])
  })

  it('sets gear chosen from the athlete’s bikes and shoes', async () => {
    const { calls, user } = await renderDashboard(gearReply({ status: 200, body: gear }))
    await startRule(user, 'Road bike', 'Ride', 'set_gear')
    const picker = await screen.findByLabelText('Use this gear')
    expect(within(picker).getByRole('group', { name: 'Bikes' })).toBeInTheDocument()
    expect(within(picker).getByRole('option', { name: 'Old hybrid (retired)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create automation' })).toBeDisabled()

    await user.selectOptions(picker, 'b1')
    expect(review()).toHaveTextContent('When a new ride activity is uploaded, set its gear to “Road bike”.')
    await user.click(screen.getByRole('button', { name: 'Create automation' }))
    // The label is the server's to set; only the gear ID is sent.
    expect(writes(calls)).toEqual([{ method: 'POST', path: 'automation', body: {
      id: 0, name: 'Road bike', rule_type: 'set_gear', sport_type: 'Ride', action_value: 'b1', conditions: [], enabled: true,
    } }])
    expect(within(await screen.findByRole('article', { name: 'Road bike' })).getByText('Use Road bike')).toBeInTheDocument()
  })

  it('retries when the gear list fails to load', async () => {
    let fail = true
    const { user } = await renderDashboard((call) => call.path === 'gear' ? (fail ? { status: 502 } : { status: 200, body: gear }) : undefined)
    await startRule(user, 'Road bike', 'Ride', 'set_gear')
    expect(await screen.findByText(/Could not load your gear/)).toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Use this gear')).toBeInTheDocument()
  })

  it('keeps a saved gear rule editable when that gear is gone from Strava', async () => {
    const saved = automation({ id: 5, name: 'Old bike', rule_type: 'set_gear', sport_type: 'Ride', action_value: 'b9', action_label: 'Steel frame' })
    const { user } = await renderDashboard(
      (call) => call.path === 'automation' && call.method === 'GET' ? { status: 200, body: dashboard({ automations: [saved] }) } : undefined,
      gearReply({ status: 200, body: gear }),
    )
    expect(within(card('Old bike')).getByText('Use Steel frame')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit Old bike' }))
    const picker = await screen.findByLabelText('Use this gear')
    expect(picker).toHaveValue('b9')
    expect(screen.getByText('This gear was removed or renamed in Strava. Choose gear again.')).toBeInTheDocument()
  })

  it('reopens a gear rule after gear access is granted', async () => {
    window.history.replaceState(null, '', '/?gear=connected')
    await renderDashboard(gearReply({ status: 200, body: gear }))
    expect(await screen.findByRole('heading', { name: 'New automation' })).toBeInTheDocument()
    expect(screen.getByLabelText('Perform this action')).toHaveValue('set_gear')
    expect(await screen.findByLabelText('Use this gear')).toBeInTheDocument()
    expect(screen.getByText('Gear connected. Choose the gear for your automation.')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('explains when gear access is declined', async () => {
    window.history.replaceState(null, '', '/?gear=declined')
    await renderDashboard()
    expect(await screen.findByText(/Gear access was not granted/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'New automation' })).not.toBeInTheDocument()
    expect(window.location.search).toBe('')
  })
})
