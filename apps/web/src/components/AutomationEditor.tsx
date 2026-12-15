import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowDown, Check, X } from 'lucide-react'
import type { AutomationDefinition, AutomationType } from '../lib/api'
import { actions, conditionProblem, rulePreview, sports, targetSports } from '../lib/automations'
import { ConditionsEditor } from './ConditionsEditor'
import { GearPicker } from './GearPicker'

interface AutomationEditorProps {
  initial: AutomationDefinition
  configured: boolean
  busy: boolean
  error: string
  onSave: (rule: AutomationDefinition) => void
  onCancel: () => void
}

const inputClass = 'mt-2 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600 disabled:opacity-50'

export function AutomationEditor({ initial, configured, busy, error, onSave, onCancel }: AutomationEditorProps) {
  const [rule, setRule] = useState(() => ({ ...initial, conditions: initial.conditions ?? [] }))
  const nameInput = useRef<HTMLInputElement>(null)
  useEffect(() => { nameInput.current?.focus() }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    const conditions = rule.conditions.map((c) => c.field === 'device_name' ? { ...c, value: c.value.trim() } : c)
    onSave({ ...rule, name: rule.name.trim(), action_value: rule.action_value.trim(), conditions })
  }

  const sameSport = rule.rule_type === 'set_sport_type' && rule.action_value === rule.sport_type
  const incomplete = !rule.name.trim()
    || (rule.rule_type === 'rename_activity' && !rule.action_value.trim())
    || ((rule.rule_type === 'set_sport_type' || rule.rule_type === 'set_gear') && !rule.action_value)
    || sameSport
    || rule.conditions.some((c) => conditionProblem(c, rule.conditions))

  return (
    <section aria-labelledby='editor-heading' className='mb-8 rounded-2xl border border-orange-200 dark:border-orange-900/60 bg-white dark:bg-slate-900 shadow-sm'>
      <div className='flex items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 px-6 py-5'>
        <div>
          <p className='text-xs font-semibold uppercase tracking-widest text-orange-700 dark:text-orange-400'>Your activity, your rules</p>
          <h2 id='editor-heading' className='mt-1 text-xl font-semibold text-slate-900 dark:text-slate-100'>{rule.id ? 'Edit automation' : 'New automation'}</h2>
        </div>
        <button type='button' onClick={onCancel} disabled={busy} aria-label='Close automation editor' className='rounded-lg p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline-orange-600 disabled:opacity-50'><X size={20} /></button>
      </div>
      <form onSubmit={submit} className='p-6'>
        <fieldset disabled={busy} className='space-y-6'>
          <div>
            <label htmlFor='automation-name' className='text-sm font-medium text-slate-800 dark:text-slate-200'>Automation name</label>
            <input ref={nameInput} id='automation-name' value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} required maxLength={80} pattern='.*\S.*' placeholder='e.g. Quiet weight sessions' className={inputClass} />
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='rounded-xl bg-slate-50 dark:bg-slate-800/50 p-4'>
              <p className='mb-4 text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400'>01 · When</p>
              <label htmlFor='automation-sport' className='text-sm font-medium text-slate-800 dark:text-slate-200'>Activity type is</label>
              <select id='automation-sport' value={rule.sport_type} onChange={(e) => setRule({ ...rule, sport_type: e.target.value })} className={inputClass}>
                {sports.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <p className='mt-3 text-sm text-slate-500 dark:text-slate-400'>Checked after each new upload to Strava. Add conditions below to narrow it down.</p>
            </div>
            <div className='rounded-xl bg-slate-50 dark:bg-slate-800/50 p-4'>
              <p className='mb-4 text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400'>02 · Then</p>
              <label htmlFor='automation-action' className='text-sm font-medium text-slate-800 dark:text-slate-200'>Perform this action</label>
              <select id='automation-action' value={rule.rule_type} onChange={(e) => setRule({ ...rule, rule_type: e.target.value as AutomationType, action_value: '', action_label: '' })} className={inputClass}>
                {Object.entries(actions).map(([id, action]) => <option key={id} value={id}>{action.label}</option>)}
              </select>
              <p className='mt-3 text-sm text-slate-500 dark:text-slate-400'>{actions[rule.rule_type].description}</p>
            </div>
          </div>
          <ConditionsEditor conditions={rule.conditions} onChange={(conditions) => setRule({ ...rule, conditions })} />
          {rule.rule_type === 'rename_activity' && <div>
            <label htmlFor='activity-title' className='text-sm font-medium text-slate-800 dark:text-slate-200'>New activity title</label>
            <input id='activity-title' value={rule.action_value} onChange={(e) => setRule({ ...rule, action_value: e.target.value })} required maxLength={100} pattern='.*\S.*' placeholder='e.g. Morning miles' aria-describedby='title-hint' className={inputClass} />
            <p id='title-hint' className='mt-2 text-sm text-slate-500 dark:text-slate-400'>Use a fixed title. Each matching activity gets this exact text.</p>
          </div>}
          {rule.rule_type === 'set_sport_type' && <div>
            <label htmlFor='target-sport' className='text-sm font-medium text-slate-800 dark:text-slate-200'>Change the sport type to</label>
            <select id='target-sport' value={rule.action_value} required onChange={(e) => setRule({ ...rule, action_value: e.target.value })} aria-describedby='target-sport-hint' className={inputClass}>
              <option value='' disabled>Choose a sport</option>
              {targetSports.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <p id='target-sport-hint' className={`mt-2 text-sm ${sameSport ? 'text-amber-800 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'}`}>{sameSport ? 'Choose a different sport from the one this automation checks for.' : 'Strava recalculates nothing else: distance, time and segments stay as recorded.'}</p>
          </div>}
          {rule.rule_type === 'set_gear' && <GearPicker value={rule.action_value} label={rule.action_label ?? ''} inputClass={inputClass} onChange={(id, name) => setRule({ ...rule, action_value: id, action_label: name })} />}
          <div className='rounded-xl border border-orange-100 dark:border-orange-900/40 bg-orange-50 dark:bg-orange-950/40 p-4' aria-live='polite'>
            <p className='flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-orange-800 dark:text-orange-300'><ArrowDown size={14} aria-hidden='true' /> 03 · Review</p>
            <p className='mt-2 font-medium leading-relaxed text-slate-900 dark:text-slate-100'>{rulePreview(rule)}</p>
            <p className='mt-2 text-sm text-slate-600 dark:text-slate-400'>Existing activities are not scanned. Other activity fields stay unchanged.</p>
          </div>
          <label className='flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300'>
            <input type='checkbox' checked={rule.enabled} onChange={(e) => setRule({ ...rule, enabled: e.target.checked })} disabled={!configured && !initial.enabled} className='mt-0.5 size-4 accent-orange-600' />
            <span><span className='font-medium'>Enable this automation</span><span className='mt-1 block text-slate-500 dark:text-slate-400'>Leave unchecked to save it paused.</span></span>
          </label>
          {!configured && <p className='text-sm text-amber-800 dark:text-amber-300'>Automatic processing is still being set up. Save this rule paused for now.</p>}
        </fieldset>
        {error && <p role='alert' className='mt-4 text-sm text-red-700 dark:text-red-400'>{error}</p>}
        <div className='mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 dark:border-slate-800 pt-5'>
          <button type='button' onClick={onCancel} disabled={busy} className='rounded-lg px-4 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50'>Cancel</button>
          <button type='submit' disabled={busy || incomplete || (!configured && rule.enabled)} className='flex items-center gap-2 rounded-lg bg-orange-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600 disabled:opacity-50'>
            <Check size={16} aria-hidden='true' />{busy ? 'Saving…' : rule.id ? 'Save changes' : 'Create automation'}
          </button>
        </div>
      </form>
    </section>
  )
}
