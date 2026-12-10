import type { AutomationDefinition, AutomationType, RecentRun } from './api'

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
}

export function sportLabel(value: string) {
  return sports.find(([id]) => id === value)?.[1] ?? value
}

export function actionSummary(rule: AutomationDefinition) {
  return rule.rule_type === 'rename_activity' ? `Rename to “${rule.action_value || 'your activity title'}”` : actions[rule.rule_type].label
}

export function rulePreview(rule: AutomationDefinition) {
  const when = rule.sport_type === '*' ? 'any new activity is uploaded' : `a new ${sportLabel(rule.sport_type).toLowerCase()} activity is uploaded`
  const then = rule.rule_type === 'mute_activity' ? 'mute it in feeds' : rule.rule_type === 'mark_commute' ? 'mark it as a commute' : `rename it to “${rule.action_value || 'your activity title'}”`
  return `When ${when}, ${then}.`
}

export const templates: Array<{ label: string; description: string; rule: AutomationDefinition }> = [
  { label: 'Quiet weight sessions', description: 'Keep strength sessions out of feeds.', rule: { id: 0, name: 'Mute weight training', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true } },
  { label: 'Name your runs', description: 'Give every new run a familiar title.', rule: { id: 0, name: 'Name my runs', rule_type: 'rename_activity', sport_type: 'Run', action_value: 'Time for a run', enabled: true } },
  { label: 'Tag bike commutes', description: 'Mark new rides as commutes.', rule: { id: 0, name: 'Tag bike commutes', rule_type: 'mark_commute', sport_type: 'Ride', action_value: '', enabled: true } },
]

/** Badge text for a run. Skipped runs say why, so nothing has to be checked in Strava. */
export function runStatus(run: RecentRun) {
  if (run.outcome === 'applied') return 'Updated'
  if (run.outcome === 'failed') return 'Failed attempt'
  if (run.skip_reason === 'sport_mismatch') return `Not ${sportLabel(run.rule_sport_type).toLowerCase()}`
  if (run.skip_reason === 'already_set') {
    return run.rule_type === 'mute_activity' ? 'Already muted' : run.rule_type === 'mark_commute' ? 'Already a commute' : 'Already has this title'
  }
  return 'No change needed'
}
