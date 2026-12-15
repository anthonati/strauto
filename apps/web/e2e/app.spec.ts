import { expect, test } from '@playwright/test'
import { fakeApi } from './fakeApi'

test('a visitor can start connecting with Strava', async ({ page }) => {
  await fakeApi(page, { connected: false })
  await page.goto('/')
  const connect = page.getByRole('link', { name: 'Connect with Strava' })
  await expect(connect).toBeVisible()
  await expect(connect).toHaveAttribute('href', '/api/auth_start')
})

test('the dashboard shows rules, history and a drawn chart', async ({ page }) => {
  await fakeApi(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your automations' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Mute weight training' })).toBeVisible()
  await expect(page.getByText('Morning Lift')).toBeVisible()
  // The chart is loaded on demand; its bars must actually render.
  await expect(page.getByText('activities updated in the last 30 days', { exact: true })).toBeVisible()
  await expect.poll(() => page.locator('.recharts-bar-rectangle').count()).toBeGreaterThan(0)
  await page.getByRole('button', { name: '7d' }).click()
  await expect(page.getByText('activities updated in the last 7 days', { exact: true })).toBeVisible()
})

test('a rule can be created, edited, paused and deleted, and survives a reload', async ({ page }) => {
  await fakeApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Add automation' }).click()
  await page.getByLabel('Automation name').fill('Name my runs')
  await page.getByLabel('Activity type is').selectOption('Run')
  await page.getByLabel('Perform this action').selectOption('rename_activity')
  await page.getByLabel('New activity title').fill('Easy run')
  await page.getByRole('button', { name: 'Create automation' }).click()
  await expect(page.getByText('Name my runs saved and active.')).toBeVisible()

  await page.reload()
  const card = page.locator('article', { has: page.getByRole('heading', { name: 'Name my runs' }) })
  await expect(card.getByText('Rename to “Easy run”')).toBeVisible()

  await page.getByRole('button', { name: 'Edit Name my runs' }).click()
  await page.getByLabel('New activity title').fill('Recovery run')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(card.getByText('Rename to “Recovery run”')).toBeVisible()

  await page.getByRole('button', { name: 'Pause Name my runs' }).click()
  await expect(card.getByText('Paused', { exact: true })).toBeVisible()

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete Name my runs' }).click()
  await expect(page.getByText('Name my runs deleted.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Mute weight training' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Name my runs' })).toHaveCount(0)
})

test('gear rules offer the gear permission before listing gear', async ({ page }) => {
  await fakeApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Add automation' }).click()
  await page.getByLabel('Perform this action').selectOption('set_gear')
  await expect(page.getByRole('link', { name: 'Connect your gear' })).toHaveAttribute('href', '/api/auth_start?access=gear')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('a gear rule is created after access is granted, and survives a reload', async ({ page }) => {
  await fakeApi(page, { gearAccess: true })
  // Strava sends the athlete back here after the permission step.
  await page.goto('/?gear=connected')
  await expect(page.getByText('Gear connected. Choose the gear for your automation.')).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  await page.getByLabel('Automation name').fill('Road bike')
  await page.getByLabel('Use this gear').selectOption('b1')
  await expect(page.getByText('When a new ride activity is uploaded, set its gear to “Road bike”.')).toBeVisible()
  await page.getByRole('button', { name: 'Create automation' }).click()
  await page.reload()
  const card = page.locator('article', { has: page.getByRole('heading', { name: 'Road bike' }) })
  await expect(card.getByText('Use Road bike')).toBeVisible()
})

test('a sport type rule can be created', async ({ page }) => {
  await fakeApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Add automation' }).click()
  await page.getByLabel('Automation name').fill('Indoor rides')
  await page.getByLabel('Activity type is').selectOption('Ride')
  await page.getByLabel('Perform this action').selectOption('set_sport_type')
  await page.getByLabel('Change the sport type to').selectOption('VirtualRide')
  await page.getByRole('button', { name: 'Create automation' }).click()
  const card = page.locator('article', { has: page.getByRole('heading', { name: 'Indoor rides' }) })
  await expect(card.getByText('Change to virtual ride')).toBeVisible()
})

test('disconnecting returns to the login page', async ({ page }) => {
  const state = await fakeApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Disconnect Strava' }).click()
  await expect(page.getByRole('link', { name: 'Connect with Strava' })).toBeVisible()
  expect(state.disconnected).toBe(true)
})

test('pages follow the dark color scheme and fit the screen', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await fakeApi(page)
  await page.goto('/')
  const card = page.locator('article').first()
  await expect(card).toBeVisible()
  // Average RGB channel of an element's background, converted by the
  // browser itself (computed colors may be oklch).
  const lightness = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')!
    context.fillStyle = getComputedStyle(el).backgroundColor
    context.fillRect(0, 0, 1, 1)
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data
    return (r + g + b) / 3
  })
  expect(await lightness('main')).toBeLessThan(60)
  expect(await lightness('article')).toBeLessThan(80)
  // Nothing should force sideways scrolling, on desktop or phone widths.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
