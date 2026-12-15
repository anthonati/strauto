import type { AutomationDefinition, AutomationType, RecentRun, RuleCondition } from './api'

export const sports = [
  ['*', 'Any activity'], ['Run', 'Run'], ['TrailRun', 'Trail run'], ['VirtualRun', 'Virtual run'],
  ['Walk', 'Walk'], ['Hike', 'Hike'], ['Ride', 'Ride'], ['MountainBikeRide', 'Mountain bike ride'],
  ['GravelRide', 'Gravel ride'], ['EBikeRide', 'E-bike ride'], ['VirtualRide', 'Virtual ride'],
  ['Swim', 'Swim'], ['WeightTraining', 'Weight training'], ['Workout', 'Workout'], ['Yoga', 'Yoga'],
  ['Pilates', 'Pilates'], ['Rowing', 'Rowing'], ['Elliptical', 'Elliptical'], ['StairStepper', 'Stair stepper'],
  ['Crossfit', 'Crossfit'], ['RockClimbing', 'Rock climbing'], ['AlpineSki', 'Alpine ski'],
  ['NordicSki', 'Nordic ski'], ['Snowboard', 'Snowboard'],
] as const

export const actions: Record<AutomationType, { label: string; description: string }> = {
  mute_activity: { label: 'Mute in feeds', description: 'Hide matching activities from home and club feeds. Their profile visibility stays the same.' },
  rename_activity: { label: 'Rename activity', description: 'Replace the activity title with the exact text you choose.' },
  mark_commute: { label: 'Mark as commute', description: 'Add the commute tag to matching activities.' },
  set_sport_type: { label: 'Change sport type', description: 'Switch matching activities to another sport type, such as rides recorded indoors to virtual rides.' },
  mark_trainer: { label: 'Mark as trainer', description: 'Flag matching activities as recorded on a trainer or treadmill.' },
  set_gear: { label: 'Set gear', description: 'Assign one of your bikes or pairs of shoes to matching activities.' },
}

/** Sports an activity can be changed to: every listed sport except "Any activity". */
export const targetSports = sports.filter(([id]) => id !== '*')

export function sportLabel(value: string) {
  return sports.find(([id]) => id === value)?.[1] ?? value
}

const gearName = (rule: AutomationDefinition) => rule.action_label || 'your chosen gear'

export function actionSummary(rule: AutomationDefinition) {
  switch (rule.rule_type) {
    case 'rename_activity': return `Rename to “${rule.action_value || 'your activity title'}”`
    case 'set_sport_type': return `Change to ${rule.action_value ? sportLabel(rule.action_value).toLowerCase() : 'another sport'}`
    case 'set_gear': return `Use ${gearName(rule)}`
    default: return actions[rule.rule_type].label
  }
}

function previewAction(rule: AutomationDefinition) {
  switch (rule.rule_type) {
    case 'mute_activity': return 'mute it in feeds'
    case 'mark_commute': return 'mark it as a commute'
    case 'mark_trainer': return 'mark it as a trainer activity'
    case 'set_sport_type': return `change its sport type to ${rule.action_value ? sportLabel(rule.action_value).toLowerCase() : 'the sport you choose'}`
    case 'set_gear': return `set its gear to ${rule.action_label ? `“${rule.action_label}”` : 'the gear you choose'}`
    case 'rename_activity': return `rename it to “${rule.action_value || 'your activity title'}”`
  }
}

export type ConditionKind = 'distance:gte' | 'distance:lte' | 'moving_time:gte' | 'moving_time:lte' | 'weekday:in'
  | 'start_time:between' | 'trainer:is' | 'commute:is' | 'manual:is' | 'device_name:contains'

/** The conditions a rule can add, in the order the editor offers them. */
export const conditionKinds: Array<[ConditionKind, string]> = [
  ['distance:gte', 'Distance at least'], ['distance:lte', 'Distance at most'],
  ['moving_time:gte', 'Moving time at least'], ['moving_time:lte', 'Moving time at most'],
  ['weekday:in', 'Day of the week'], ['start_time:between', 'Start time'],
  ['trainer:is', 'Trainer activity'], ['commute:is', 'Commute'], ['manual:is', 'Manual entry'],
  ['device_name:contains', 'Device name'],
]

export const kindOf = (condition: RuleCondition) => `${condition.field}:${condition.op}` as ConditionKind

export function newCondition(kind: ConditionKind): RuleCondition {
  switch (kind) {
    case 'distance:gte': return { field: 'distance', op: 'gte', value: 3 }
    case 'distance:lte': return { field: 'distance', op: 'lte', value: 10 }
    case 'moving_time:gte': return { field: 'moving_time', op: 'gte', value: 30 }
    case 'moving_time:lte': return { field: 'moving_time', op: 'lte', value: 60 }
    case 'weekday:in': return { field: 'weekday', op: 'in', value: [1, 2, 3, 4, 5] }
    case 'start_time:between': return { field: 'start_time', op: 'between', value: ['06:00', '09:00'] }
    case 'trainer:is': return { field: 'trainer', op: 'is', value: true }
    case 'commute:is': return { field: 'commute', op: 'is', value: true }
    case 'manual:is': return { field: 'manual', op: 'is', value: false }
    case 'device_name:contains': return { field: 'device_name', op: 'contains', value: '' }
  }
}

export const weekdays = [[1, 'Mon', 'Monday'], [2, 'Tue', 'Tuesday'], [3, 'Wed', 'Wednesday'], [4, 'Thu', 'Thursday'], [5, 'Fri', 'Friday'], [6, 'Sat', 'Saturday'], [7, 'Sun', 'Sunday']] as const

/** What is wrong with a condition, or '' if it can be saved. Mirrors the server's checks. */
export function conditionProblem(condition: RuleCondition, all: RuleCondition[] = [condition]) {
  switch (condition.field) {
    case 'distance': {
      const v = condition.value
      if (!(v > 0 && v <= 1000) || !/^[0-9]+(\.[0-9]{1,2})?$/.test(String(v))) return 'Enter miles from 0.01 to 1,000, with up to two decimals.'
      break
    }
    case 'moving_time':
      if (!Number.isInteger(condition.value) || condition.value < 1 || condition.value > 2880) return 'Enter whole minutes from 1 to 2,880.'
      break
    case 'weekday':
      if (condition.value.length === 0) return 'Choose at least one day.'
      break
    case 'start_time':
      if (condition.value.some((t) => !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(t))) return 'Choose both times.'
      if (condition.value[0] === condition.value[1]) return 'Choose two different times.'
      break
    case 'device_name':
      if (!condition.value.trim()) return 'Enter part of the device name.'
      break
  }
  if (condition.field === 'distance' || condition.field === 'moving_time') {
    const low = all.find((c) => c.field === condition.field && c.op === 'gte')?.value as number | undefined
    const high = all.find((c) => c.field === condition.field && c.op === 'lte')?.value as number | undefined
    if (condition.op === 'lte' && low !== undefined && high !== undefined && low > high) return 'The most can’t be less than the least.'
  }
  return ''
}

const miles = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${n === 1 ? 'mile' : 'miles'}`
const minutes = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'minute' : 'minutes'}`

const sortedDays = (days: number[]) => [...days].sort((a, b) => a - b)

function dayList(days: number[]) {
  const sorted = sortedDays(days)
  if (sorted.join() === '1,2,3,4,5') return 'a weekday'
  if (sorted.join() === '6,7') return 'a weekend'
  if (sorted.length === 7) return 'any day'
  return joinList(sorted.map((d) => weekdays[d - 1][2]))
}

function joinList(items: string[]) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** Short text for a condition chip on a rule card. */
export function conditionSummary(condition: RuleCondition) {
  switch (condition.field) {
    case 'distance': return condition.op === 'gte' ? `${miles(condition.value)} or more` : `Up to ${miles(condition.value)}`
    case 'moving_time': return condition.op === 'gte' ? `${minutes(condition.value)} or more` : `Up to ${minutes(condition.value)}`
    case 'weekday': {
      const days = sortedDays(condition.value)
      if (days.join() === '1,2,3,4,5') return 'Weekdays'
      if (days.join() === '6,7') return 'Weekends'
      if (days.length === 7) return 'Any day'
      return days.map((d) => weekdays[d - 1][1]).join(', ')
    }
    case 'start_time': return `Starts ${condition.value[0]}–${condition.value[1]}`
    case 'trainer': return condition.value ? 'On a trainer' : 'Not on a trainer'
    case 'commute': return condition.value ? 'Commutes' : 'Not commutes'
    case 'manual': return condition.value ? 'Manual entries' : 'Recorded, not manual'
    case 'device_name': return `Device: ${condition.value}`
  }
}

function previewCondition(condition: RuleCondition) {
  switch (condition.field) {
    case 'distance': return `it is ${condition.op === 'gte' ? 'at least' : 'at most'} ${miles(condition.value)}`
    case 'moving_time': return `its moving time is ${condition.op === 'gte' ? 'at least' : 'at most'} ${minutes(condition.value)}`
    case 'weekday': { const days = dayList(condition.value); return days === 'any day' ? 'it starts on any day' : `it starts on ${days}` }
    case 'start_time': return `it starts between ${condition.value[0]} and ${condition.value[1]}`
    case 'trainer': return condition.value ? 'it is a trainer activity' : 'it is not a trainer activity'
    case 'commute': return condition.value ? 'it is a commute' : 'it is not a commute'
    case 'manual': return condition.value ? 'it was entered manually' : 'it was recorded, not entered manually'
    case 'device_name': return `its device name contains “${condition.value || 'your text'}”`
  }
}

export function rulePreview(rule: AutomationDefinition) {
  const when = rule.sport_type === '*' ? 'any new activity is uploaded' : `a new ${sportLabel(rule.sport_type).toLowerCase()} activity is uploaded`
  const conditions = (rule.conditions ?? []).map(previewCondition)
  const also = conditions.length ? ` and ${joinList(conditions)}` : ''
  return `When ${when}${also}, ${previewAction(rule)}.`
}

export const templates: Array<{ label: string; description: string; rule: AutomationDefinition }> = [
  { label: 'Quiet weight sessions', description: 'Keep strength sessions out of feeds.', rule: { id: 0, name: 'Mute weight training', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true } },
  { label: 'Name your runs', description: 'Give every new run a familiar title.', rule: { id: 0, name: 'Name my runs', rule_type: 'rename_activity', sport_type: 'Run', action_value: 'Time for a run', enabled: true } },
  { label: 'Tag bike commutes', description: 'Mark weekday rides under 15 miles as commutes.', rule: { id: 0, name: 'Tag bike commutes', rule_type: 'mark_commute', sport_type: 'Ride', action_value: '', conditions: [{ field: 'weekday', op: 'in', value: [1, 2, 3, 4, 5] }, { field: 'distance', op: 'lte', value: 15 }], enabled: true } },
]

/** Badge text for a run. Skipped runs say why, so nothing has to be checked in Strava. */
export function runStatus(run: RecentRun) {
  if (run.outcome === 'applied') return 'Updated'
  if (run.outcome === 'failed') return 'Failed attempt'
  if (run.skip_reason === 'sport_mismatch') return `Not ${sportLabel(run.rule_sport_type).toLowerCase()}`
  if (run.skip_reason === 'condition_mismatch') return 'Conditions not met'
  if (run.skip_reason === 'overridden') return 'An earlier rule took priority'
  if (run.skip_reason === 'already_set') {
    const already: Record<AutomationType, string> = {
      mute_activity: 'Already muted', mark_commute: 'Already a commute', rename_activity: 'Already has this title',
      set_sport_type: 'Already this sport', mark_trainer: 'Already a trainer activity', set_gear: 'Already has this gear',
    }
    return already[run.rule_type] ?? 'No change needed'
  }
  return 'No change needed'
}
