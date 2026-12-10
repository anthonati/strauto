import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Login } from './Login'

function visit(search: string) {
  window.history.replaceState(null, '', '/' + search)
}

describe('Login', () => {
  afterEach(() => visit(''))

  it('links to the Strava connection flow and explains the access asked for', () => {
    render(<Login />)
    expect(screen.getByRole('link', { name: 'Connect with Strava' })).toHaveAttribute('href', '/api/auth_start')
    expect(screen.getByText(/read and edit your Strava activities/)).toBeInTheDocument()
  })

  it('asks again for write access when it was not granted', () => {
    visit('?error=missing_scopes')
    render(<Login />)
    expect(screen.getByRole('alert')).toHaveTextContent('Please grant activity read and write access to use Strauto.')
  })

  it('says when the athlete cancelled on Strava', () => {
    visit('?error=access_denied')
    render(<Login />)
    expect(screen.getByRole('alert')).toHaveTextContent('Strava connection was cancelled.')
  })
})
