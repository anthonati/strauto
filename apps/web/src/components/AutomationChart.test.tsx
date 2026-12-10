import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import AutomationChart from './AutomationChart'
import { automation, fakeApi, stats } from '../test/fakeApi'

describe('AutomationChart', () => {
  it('shows the 30-day total and switches ranges', async () => {
    const { calls } = fakeApi((call) => call.path.startsWith('automation_stats?range=7d') ? { status: 200, body: stats({ range: '7d', total: 1 }) } : undefined)
    render(<AutomationChart automations={[automation()]} reloadKey={0} />)
    expect(await screen.findByText('3 activities updated in the last 30 days.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '30d' })).toHaveAttribute('aria-pressed', 'true')
    // A table gives screen readers the same numbers as the bars.
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3)

    await userEvent.click(screen.getByRole('button', { name: '7d' }))
    expect(await screen.findByText('1 activity updated in the last 7 days.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true')
    expect(calls.map((call) => new URLSearchParams(call.path.split('?')[1]).get('range'))).toEqual(['30d', '7d'])
  })

  it.each([['90d', 'in the last 13 weeks'], ['12m', 'in the last 12 months']] as const)('offers the %s range', async (range, phrase) => {
    const { calls } = fakeApi()
    render(<AutomationChart automations={[automation()]} reloadKey={0} />)
    await userEvent.click(screen.getByRole('button', { name: range }))
    expect(await screen.findByText(`3 activities updated ${phrase}.`)).toBeInTheDocument()
    expect(calls.at(-1)?.path).toContain(`range=${range}`)
  })

  it('says when nothing was updated', async () => {
    fakeApi(() => ({ status: 200, body: stats({ total: 0, buckets: [] }) }))
    render(<AutomationChart automations={[automation()]} reloadKey={0} />)
    expect(await screen.findByText('No activities updated in the last 30 days.')).toBeInTheDocument()
  })

  it('recovers from a failed load with Try again', async () => {
    let failures = 1
    const { calls } = fakeApi((call) => call.path.startsWith('automation_stats') && failures-- > 0 ? { status: 502 } : undefined)
    render(<AutomationChart automations={[automation()]} reloadKey={0} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the chart. The request failed. Please try again.')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('3 activities updated in the last 30 days.')).toBeInTheDocument()
    expect(calls).toHaveLength(2)
  })

  it('reloads when the dashboard refreshes its history', async () => {
    const { calls } = fakeApi()
    const { rerender } = render(<AutomationChart automations={[automation()]} reloadKey={0} />)
    await screen.findByText('3 activities updated in the last 30 days.')
    rerender(<AutomationChart automations={[automation()]} reloadKey={1} />)
    await screen.findByText('3 activities updated in the last 30 days.')
    expect(calls).toHaveLength(2)
  })
})
