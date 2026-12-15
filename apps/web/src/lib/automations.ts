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

export function rulePreview(rule: AutomationDefinition) {
  const when = rule.sport_type === '*' ? 'any new activity is uploaded' : `a new ${sportLabel(rule.sport_type).toLowerCase()} activity is uploaded`
  return `When ${when}, ${previewAction(rule)}.`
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
    const already: Record<AutomationType, string> = {
      mute_activity: 'Already muted', mark_commute: 'Already a commute', rename_activity: 'Already has this title',
      set_sport_type: 'Already this sport', mark_trainer: 'Already a trainer activity', set_gear: 'Already has this gear',
    }
    return already[run.rule_type] ?? 'No change needed'
  }
  return 'No change needed'
}
