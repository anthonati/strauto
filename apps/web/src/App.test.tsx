import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { App } from './App'
import { fakeApi } from './test/fakeApi'

const renderApp = () => render(<MemoryRouter><App /></MemoryRouter>)

describe('App', () => {
  it('shows the login page to visitors who are not connected', async () => {
    fakeApi((call) => call.path === 'me' ? { status: 401 } : undefined)
    renderApp()
    expect(screen.getByText('Loading Strauto…')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Connect with Strava' })).toHaveAttribute('href', '/api/auth_start')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('opens the dashboard for a connected athlete', async () => {
    fakeApi()
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Your automations' })).toBeInTheDocument()
    expect(screen.getByText('Alex Runner')).toBeInTheDocument()
  })

  it('explains a server problem on the login page', async () => {
    fakeApi((call) => call.path === 'me' ? { status: 503, body: 'missing configuration' } : undefined)
    renderApp()
    expect(await screen.findByRole('alert')).toHaveTextContent('Strauto is not configured yet.')
  })
})
