import { vi } from 'vitest'
import type { AutomationDashboard, AutomationStats, AutomationSummary, ConnectedAthlete } from '../lib/api'

export interface ApiCall {
  method: string
  path: string
  body: unknown
}

type Reply = { status: number; body?: unknown }
type Handler = (call: ApiCall) => Reply | undefined

/**
 * Replaces fetch with a fake Strauto API. Each handler may answer a request;
 * the first answer wins, then the defaults below apply. Every request is
 * recorded in `calls`.
 */
export function fakeApi(...handlers: Handler[]) {
  const calls: ApiCall[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const call: ApiCall = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace(/^\/api\//, '') + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }
    calls.push(call)
    const reply = handlers.map((handler) => handler(call)).find(Boolean) ?? defaults(call)
    const text = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    return new Response(reply.status === 204 ? null : text, { status: reply.status })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

export const athlete: ConnectedAthlete = { first_name: 'Alex', last_name: 'Runner', mute_weight_training: true }

export function automation(overrides: Partial<AutomationSummary> = {}): AutomationSummary {
  return {
    id: 1, name: 'Mute weight training', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true,
    activities_checked: 42, activities_updated: 38, failed_activities: 1, last_run_at: '2026-12-09T10:00:00Z', last_outcome: 'applied',
    ...overrides,
  }
}

export function dashboard(overrides: Partial<AutomationDashboard> = {}): AutomationDashboard {
  return { automations: [automation()], recent_runs: [], automation_configured: true, max_automations: 10, ...overrides }
}

export function stats(overrides: Partial<AutomationStats> = {}): AutomationStats {
  return {
    range: '30d', bucket: 'day', time_zone: 'UTC', total: 3,
    buckets: [{ start: '2026-12-08', total: 1, by_rule: { 1: 1 } }, { start: '2026-12-09', total: 2, by_rule: { 1: 2 } }],
    ...overrides,
  }
}

function defaults(call: ApiCall): Reply {
  if (call.path === 'me') return { status: 200, body: athlete }
  if (call.path === 'automation' && call.method === 'GET') return { status: 200, body: dashboard() }
  if (call.path.startsWith('automation_stats')) {
    const range = new URLSearchParams(call.path.split('?')[1]).get('range') ?? '30d'
    return { status: 200, body: stats({ range: range as AutomationStats['range'] }) }
  }
  return { status: 500 }
}
