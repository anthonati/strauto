import { describe, expect, it } from 'vitest'
import { actionSummary, conditionProblem, conditionSummary, newCondition, conditionKinds, rulePreview, runStatus, sportLabel, templates } from './automations'
import type { RecentRun, RuleCondition } from './api'

const run = (overrides: Partial<RecentRun>): RecentRun => ({
  automation_id: 1, automation_name: 'Rule', activity_id: 2, outcome: 'skipped', last_run_at: '2026-12-09T10:00:00Z',
  checked: true, updated: false, rule_type: 'mute_activity', rule_sport_type: 'WeightTraining',
  activity_name: 'Lunch Run', activity_sport_type: 'Run', skip_reason: null, ...overrides,
})

describe('automation wording', () => {
  it('labels sports, falling back to the raw value', () => {
    expect(sportLabel('WeightTraining')).toBe('Weight training')
    expect(sportLabel('*')).toBe('Any activity')
    expect(sportLabel('Kitesurf')).toBe('Kitesurf')
  })

  it('previews each action in the review step', () => {
    expect(rulePreview({ id: 0, name: 'x', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true }))
      .toBe('When a new weight training activity is uploaded, mute it in feeds.')
    expect(rulePreview({ id: 0, name: 'x', rule_type: 'mark_commute', sport_type: '*', action_value: '', enabled: true }))
      .toBe('When any new activity is uploaded, mark it as a commute.')
    expect(rulePreview({ id: 0, name: 'x', rule_type: 'rename_activity', sport_type: 'Run', action_value: 'Easy run', enabled: true }))
      .toBe('When a new run activity is uploaded, rename it to “Easy run”.')
    expect(rulePreview({ id: 0, name: 'x', rule_type: 'rename_activity', sport_type: 'Run', action_value: '', enabled: true }))
      .toContain('your activity title')
  })

  it('summarizes actions on cards', () => {
    expect(actionSummary({ id: 1, name: 'x', rule_type: 'rename_activity', sport_type: 'Run', action_value: 'Easy run', enabled: true })).toBe('Rename to “Easy run”')
    expect(actionSummary({ id: 1, name: 'x', rule_type: 'mute_activity', sport_type: 'Run', action_value: '', enabled: true })).toBe('Mute in feeds')
  })

  it('says why a run made no change', () => {
    expect(runStatus(run({ outcome: 'applied' }))).toBe('Updated')
    expect(runStatus(run({ outcome: 'failed' }))).toBe('Failed attempt')
    expect(runStatus(run({ skip_reason: 'sport_mismatch' }))).toBe('Not weight training')
    expect(runStatus(run({ skip_reason: 'already_set' }))).toBe('Already muted')
    expect(runStatus(run({ skip_reason: 'already_set', rule_type: 'mark_commute' }))).toBe('Already a commute')
    expect(runStatus(run({ skip_reason: 'already_set', rule_type: 'rename_activity' }))).toBe('Already has this title')
    expect(runStatus(run({ skip_reason: 'already_set', rule_type: 'set_sport_type' }))).toBe('Already this sport')
    expect(runStatus(run({ skip_reason: 'already_set', rule_type: 'mark_trainer' }))).toBe('Already a trainer activity')
    expect(runStatus(run({ skip_reason: 'already_set', rule_type: 'set_gear' }))).toBe('Already has this gear')
    expect(runStatus(run({ skip_reason: 'condition_mismatch' }))).toBe('Conditions not met')
    expect(runStatus(run({ skip_reason: 'overridden' }))).toBe('An earlier rule took priority')
    expect(runStatus(run({}))).toBe('No change needed')
  })

  it('describes the sport type, trainer and gear actions', () => {
    const rule = { id: 0, name: 'x', sport_type: 'Ride', enabled: true }
    expect(rulePreview({ ...rule, rule_type: 'set_sport_type', action_value: 'VirtualRide' }))
      .toBe('When a new ride activity is uploaded, change its sport type to virtual ride.')
    expect(rulePreview({ ...rule, rule_type: 'set_sport_type', action_value: '' })).toContain('the sport you choose')
    expect(rulePreview({ ...rule, rule_type: 'mark_trainer', action_value: '' }))
      .toBe('When a new ride activity is uploaded, mark it as a trainer activity.')
    expect(rulePreview({ ...rule, rule_type: 'set_gear', action_value: 'b1', action_label: 'Road bike' }))
      .toBe('When a new ride activity is uploaded, set its gear to “Road bike”.')
    expect(rulePreview({ ...rule, rule_type: 'set_gear', action_value: '' })).toContain('the gear you choose')
    expect(actionSummary({ ...rule, rule_type: 'set_sport_type', action_value: 'VirtualRide' })).toBe('Change to virtual ride')
    expect(actionSummary({ ...rule, rule_type: 'mark_trainer', action_value: '' })).toBe('Mark as trainer')
    expect(actionSummary({ ...rule, rule_type: 'set_gear', action_value: 'b1', action_label: 'Road bike' })).toBe('Use Road bike')
    expect(actionSummary({ ...rule, rule_type: 'set_gear', action_value: 'b1' })).toBe('Use your chosen gear')
  })

  it('offers templates that are valid new rules', () => {
    for (const template of templates) {
      expect(template.rule.id).toBe(0)
      expect(template.rule.name.trim()).not.toBe('')
      for (const c of template.rule.conditions ?? []) expect(conditionProblem(c, template.rule.conditions)).toBe('')
      if (template.rule.rule_type === 'rename_activity') expect(template.rule.action_value.trim()).not.toBe('')
    }
  })

  it('previews conditions in the review step', () => {
    const rule = { id: 0, name: 'x', rule_type: 'mark_commute' as const, sport_type: 'Ride', action_value: '', enabled: true }
    expect(rulePreview({ ...rule, conditions: [
      { field: 'weekday', op: 'in', value: [5, 1, 2, 3, 4] },
      { field: 'start_time', op: 'between', value: ['06:00', '09:30'] },
      { field: 'distance', op: 'lte', value: 12.5 },
    ] })).toBe('When a new ride activity is uploaded and it starts on a weekday, it starts between 06:00 and 09:30 and it is at most 12.5 miles, mark it as a commute.')
    expect(rulePreview({ ...rule, conditions: [{ field: 'moving_time', op: 'gte', value: 1 }] }))
      .toBe('When a new ride activity is uploaded and its moving time is at least 1 minute, mark it as a commute.')
    expect(rulePreview({ ...rule, conditions: [{ field: 'weekday', op: 'in', value: [7, 6] }] })).toContain('it starts on a weekend')
    expect(rulePreview({ ...rule, conditions: [{ field: 'weekday', op: 'in', value: [3, 1] }] })).toContain('it starts on Monday and Wednesday')
    expect(rulePreview({ ...rule, conditions: [{ field: 'trainer', op: 'is', value: false }] })).toContain('it is not a trainer activity')
    expect(rulePreview({ ...rule, conditions: [{ field: 'device_name', op: 'contains', value: 'Edge' }] })).toContain('its device name contains “Edge”')
  })

  it('summarizes conditions on cards', () => {
    const cases: Array<[RuleCondition, string]> = [
      [{ field: 'distance', op: 'gte', value: 3.1 }, '3.1 miles or more'],
      [{ field: 'distance', op: 'lte', value: 1 }, 'Up to 1 mile'],
      [{ field: 'moving_time', op: 'gte', value: 90 }, '90 minutes or more'],
      [{ field: 'weekday', op: 'in', value: [1, 2, 3, 4, 5] }, 'Weekdays'],
      [{ field: 'weekday', op: 'in', value: [7, 6] }, 'Weekends'],
      [{ field: 'weekday', op: 'in', value: [7, 1, 3] }, 'Mon, Wed, Sun'],
      [{ field: 'start_time', op: 'between', value: ['22:00', '05:00'] }, 'Starts 22:00–05:00'],
      [{ field: 'commute', op: 'is', value: false }, 'Not commutes'],
      [{ field: 'manual', op: 'is', value: true }, 'Manual entries'],
      [{ field: 'device_name', op: 'contains', value: 'Zwift' }, 'Device: Zwift'],
    ]
    for (const [condition, text] of cases) expect(conditionSummary(condition)).toBe(text)
  })

  it('checks conditions as the server does', () => {
    for (const [kind] of conditionKinds) {
      const condition = newCondition(kind)
      // A new device condition starts empty so the athlete types the name.
      expect(conditionProblem(condition)).toBe(kind === 'device_name:contains' ? 'Enter part of the device name.' : '')
    }
    const distance = (value: number): RuleCondition => ({ field: 'distance', op: 'gte', value })
    expect(conditionProblem(distance(0.01))).toBe('')
    expect(conditionProblem(distance(1000))).toBe('')
    for (const bad of [0, -1, 1000.01, 1.234, Number.NaN]) expect(conditionProblem(distance(bad))).not.toBe('')
    const minutes = (value: number): RuleCondition => ({ field: 'moving_time', op: 'lte', value })
    for (const bad of [0, 2881, 30.5, Number.NaN]) expect(conditionProblem(minutes(bad))).not.toBe('')
    expect(conditionProblem({ field: 'weekday', op: 'in', value: [] })).toBe('Choose at least one day.')
    expect(conditionProblem({ field: 'start_time', op: 'between', value: ['06:00', '06:00'] })).toBe('Choose two different times.')
    expect(conditionProblem({ field: 'start_time', op: 'between', value: ['06:00', ''] })).toBe('Choose both times.')
    expect(conditionProblem({ field: 'device_name', op: 'contains', value: '  ' })).not.toBe('')
    const range: RuleCondition[] = [distance(10), { field: 'distance', op: 'lte', value: 5 }]
    expect(conditionProblem(range[1], range)).toBe('The most can’t be less than the least.')
    expect(conditionProblem(range[0], range)).toBe('')
  })
})
