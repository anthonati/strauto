export interface ConnectedAthlete {
  first_name: string
  last_name: string
  mute_weight_training: boolean
}

export type AutomationType = 'mute_activity' | 'rename_activity' | 'mark_commute' | 'set_sport_type' | 'mark_trainer' | 'set_gear'

/**
 * An extra test a rule applies after its activity type; every one must match.
 * Distances are miles, moving times whole minutes, weekdays ISO numbers
 * (Monday is 1, Sunday 7), and start times the activity's local "HH:MM",
 * as a window that may run past midnight.
 */
export type RuleCondition =
  | { field: 'distance' | 'moving_time'; op: 'gte' | 'lte'; value: number }
  | { field: 'weekday'; op: 'in'; value: number[] }
  | { field: 'start_time'; op: 'between'; value: [string, string] }
  | { field: 'trainer' | 'commute' | 'manual'; op: 'is'; value: boolean }
  | { field: 'device_name'; op: 'contains'; value: string }

export interface AutomationDefinition {
  id: number
  name: string
  rule_type: AutomationType
  sport_type: string
  action_value: string
  /** The gear's name for set_gear rules. Set by the server; ignored when saving. */
  action_label?: string
  /** Missing on rules saved before conditions existed. */
  conditions?: RuleCondition[]
  enabled: boolean
}

export interface GearItem {
  id: string
  name: string
  kind: 'bike' | 'shoe'
  primary: boolean
  retired: boolean
}

/** access is false until the athlete lets Strauto read their gear. */
export interface GearList {
  access: boolean
  gear: GearItem[]
}

export interface AutomationSummary extends AutomationDefinition {
  /** Rules run in this order; when two change the same field, the first wins. */
  position?: number
  activities_checked: number
  activities_updated: number
  failed_activities: number
  last_run_at: string | null
  last_outcome: 'applied' | 'skipped' | 'failed' | null
}

export type RecentRun = AutomationDashboard['recent_runs'][number]

export interface AutomationDashboard {
  automations: AutomationSummary[]
  recent_runs: Array<{
    automation_id: number
    automation_name: string
    activity_id: number
    outcome: 'applied' | 'skipped' | 'failed'
    last_run_at: string
    checked: boolean
    updated: boolean
    rule_type: AutomationType
    rule_sport_type: string
    /** Saved since run details were added; null on older runs. */
    activity_name: string | null
    activity_sport_type: string | null
    /** overridden: an earlier rule in the athlete's order changed the same field. */
    skip_reason: 'sport_mismatch' | 'condition_mismatch' | 'already_set' | 'overridden' | null
  }>
  automation_configured: boolean
  max_automations: number
}

export function getAutomations() {
  return request<AutomationDashboard>('automation')
}

export type StatsRange = '7d' | '30d' | '90d' | '12m'

export interface StatsBucket {
  start: string
  total: number
  by_rule: Record<string, number>
}

export interface AutomationStats {
  range: StatsRange
  bucket: 'day' | 'week' | 'month'
  time_zone: string
  total: number
  buckets: StatsBucket[]
}

export function getAutomationStats(range: StatsRange, timeZone: string) {
  const query = new URLSearchParams({ range, tz: timeZone })
  return request<AutomationStats>(`automation_stats?${query}`)
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  if (response.status === 401) throw new Error('not connected')
  if (!response.ok) {
    if (response.status === 409) throw new Error('Your automations changed in another window. Refresh to see the latest list.')
    if (response.status === 422) throw new Error('You can save up to 10 automations. Delete one before adding another.')
    if (response.status === 404) throw new Error('This automation no longer exists. Refresh to see the latest list.')
    if (response.status === 403) throw new Error('Strauto can’t see your gear yet. Connect your gear, then try again.')
    if (response.status === 400) throw new Error('Check the automation fields, or refresh the page if you have an older version open.')
    const detail = response.status === 503 ? await response.text() : ''
    if (detail.trim() === 'automation is not configured') {
      throw new Error('Automatic processing is still being set up. You can save your automation paused.')
    }
    throw new Error(response.status === 503 ? 'Strauto is not configured yet.' : 'The request failed. Please try again.')
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export function getGear() {
  return request<GearList>('gear')
}

export function getMe() {
  return request<ConnectedAthlete>('me')
}

export function saveAutomation(automation: AutomationDefinition) {
  // The server looks up the gear's name itself, so the label is never sent.
  const definition = { ...automation }
  delete definition.action_label
  return request<AutomationDefinition>('automation', {
    method: automation.id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(definition),
  })
}

/** Saves the order rules run in. ids lists every rule once, first rule first. */
export function reorderAutomations(ids: number[]) {
  return request<void>('automation_order', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
}

export function deleteAutomation(id: number) {
  return request<void>('automation', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}

export function disconnect() {
  return request<void>('disconnect', { method: 'POST' })
}
