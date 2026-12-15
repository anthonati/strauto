import { describe, expect, it } from 'vitest'
import { actionSummary, rulePreview, runStatus, sportLabel, templates } from './automations'
import type { RecentRun } from './api'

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
      if (template.rule.rule_type === 'rename_activity') expect(template.rule.action_value.trim()).not.toBe('')
    }
  })
})
