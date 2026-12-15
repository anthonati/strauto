import type { Page } from '@playwright/test'

export interface Rule {
  id: number
  name: string
  rule_type: 'mute_activity' | 'rename_activity' | 'mark_commute' | 'set_sport_type' | 'mark_trainer' | 'set_gear'
  sport_type: string
  action_value: string
  action_label?: string
  conditions?: Array<{ field: string; op: string; value: unknown }>
  enabled: boolean
}

/** A stateful fake of the Strauto API, so saved rules survive a reload. */
export async function fakeApi(page: Page, options: { connected?: boolean; gearAccess?: boolean } = {}) {
  const state = {
    connected: options.connected ?? true,
    rules: [{ id: 1, name: 'Mute weight training', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true }] as Rule[],
    disconnected: false,
    orders: [] as number[][],
  }
  const today = new Date()
  const day = (offset: number) => new Date(today.getTime() - offset * 86_400_000).toISOString().slice(0, 10)

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/', '')
    const json = (status: number, body?: unknown) => route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body) })
    if (!state.connected && path !== 'auth_start') return json(401)
    if (path === 'me') return json(200, { first_name: 'Alex', last_name: 'Runner', mute_weight_training: true })
    if (path === 'automation_stats') {
      const buckets = Array.from({ length: 30 }, (_, i) => ({ start: day(29 - i), total: i % 3, by_rule: { 1: i % 3 } }))
      return json(200, { range: url.searchParams.get('range'), bucket: 'day', time_zone: 'UTC', total: buckets.reduce((n, b) => n + b.total, 0), buckets })
    }
    if (path === 'gear') {
      return json(200, options.gearAccess ? { access: true, gear: [
        { id: 'b1', name: 'Road bike', kind: 'bike', primary: true, retired: false },
        { id: 'g7', name: 'Pegasus', kind: 'shoe', primary: true, retired: false },
      ] } : { access: false, gear: [] })
    }
    if (path === 'automation_order') {
      const { ids } = request.postDataJSON() as { ids: number[] }
      if ([...ids].sort().join() !== state.rules.map((rule) => rule.id).sort().join()) return json(409)
      state.orders.push(ids)
      state.rules = ids.map((id) => state.rules.find((rule) => rule.id === id)!)
      return json(204)
    }
    if (path === 'disconnect') { state.connected = false; state.disconnected = true; return json(204) }
    if (path === 'automation') {
      if (request.method() === 'GET') {
        return json(200, {
          automations: state.rules.map((rule) => ({ ...rule, activities_checked: rule.id === 1 ? 42 : 0, activities_updated: rule.id === 1 ? 38 : 0, failed_activities: 0, last_run_at: null, last_outcome: null })),
          recent_runs: state.rules.some((rule) => rule.id === 1) ? [{
            automation_id: 1, automation_name: 'Mute weight training', activity_id: 900, outcome: 'applied', last_run_at: today.toISOString(),
            checked: true, updated: true, rule_type: 'mute_activity', rule_sport_type: 'WeightTraining', activity_name: 'Morning Lift', activity_sport_type: 'WeightTraining', skip_reason: null,
          }] : [],
          automation_configured: true, max_automations: 10,
        })
      }
      const body = request.postDataJSON() as Rule
      if (request.method() === 'DELETE') { state.rules = state.rules.filter((rule) => rule.id !== body.id); return json(204) }
      const label = body.rule_type === 'set_gear' ? ({ b1: 'Road bike', g7: 'Pegasus' } as Record<string, string>)[body.action_value] ?? '' : ''
      const saved = { ...body, action_label: label, id: body.id || Math.max(0, ...state.rules.map((rule) => rule.id)) + 1 }
      state.rules = request.method() === 'POST' ? [...state.rules, saved] : state.rules.map((rule) => rule.id === saved.id ? saved : rule)
      return json(request.method() === 'POST' ? 201 : 200, saved)
    }
    return json(404)
  })
  return state
}
