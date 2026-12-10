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
    expect(runStatus(run({}))).toBe('No change needed')
  })

  it('offers templates that are valid new rules', () => {
    for (const template of templates) {
      expect(template.rule.id).toBe(0)
      expect(template.rule.name.trim()).not.toBe('')
      if (template.rule.rule_type === 'rename_activity') expect(template.rule.action_value.trim()).not.toBe('')
    }
  })
})
