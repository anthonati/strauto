import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { RuleCondition } from '../lib/api'
import { conditionKinds, conditionProblem, kindOf, newCondition, weekdays, type ConditionKind } from '../lib/automations'

interface ConditionsEditorProps {
  conditions: RuleCondition[]
  onChange: (conditions: RuleCondition[]) => void
}

const fieldClass = 'rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600'

const labelOf = (kind: ConditionKind) => conditionKinds.find(([id]) => id === kind)?.[1] ?? kind

/** The optional conditions of a rule. Every condition must match for the rule to act. */
export function ConditionsEditor({ conditions, onChange }: ConditionsEditorProps) {
  const used = new Set(conditions.map(kindOf))
  const available = conditionKinds.filter(([kind]) => !used.has(kind))
  const [next, setNext] = useState<ConditionKind>(available[0]?.[0] ?? 'distance:gte')
  const choice = available.some(([kind]) => kind === next) ? next : available[0]?.[0]

  const update = (index: number, condition: RuleCondition) => onChange(conditions.map((c, i) => i === index ? condition : c))

  return (
    <div className='rounded-xl border border-slate-200 dark:border-slate-800 p-4'>
      <div className='flex flex-wrap items-baseline justify-between gap-2'>
        <h3 className='text-sm font-medium text-slate-800 dark:text-slate-200'>Only when</h3>
        <p className='text-xs text-slate-500 dark:text-slate-400'>Optional. Every condition must match.</p>
      </div>
      {conditions.length === 0 && <p className='mt-2 text-sm text-slate-500 dark:text-slate-400'>No conditions: every matching activity type is changed.</p>}
      {conditions.length > 0 && <ul className='mt-3 space-y-3'>
        {conditions.map((condition, index) => {
          const kind = kindOf(condition)
          const problem = conditionProblem(condition, conditions)
          return (
            <li key={kind} className='rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3'>
              <div className='flex items-start gap-2'>
                <div className='flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2'>
                  <span className='min-w-36 text-sm font-medium text-slate-700 dark:text-slate-300'>{labelOf(kind)}</span>
                  <ConditionInput condition={condition} label={labelOf(kind)} problemId={problem ? `condition-${kind}-problem` : undefined} onChange={(c) => update(index, c)} />
                </div>
                <button type='button' onClick={() => onChange(conditions.filter((_, i) => i !== index))} aria-label={`Remove ${labelOf(kind).toLowerCase()} condition`} className='shrink-0 rounded-lg p-1.5 text-slate-400 dark:text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200'><X size={16} aria-hidden='true' /></button>
              </div>
              {problem && <p id={`condition-${kind}-problem`} className='mt-2 text-sm text-amber-800 dark:text-amber-300'>{problem}</p>}
            </li>
          )
        })}
      </ul>}
      {choice && <div className='mt-3 flex flex-wrap items-center gap-2'>
        <select aria-label='Condition to add' value={choice} onChange={(e) => setNext(e.target.value as ConditionKind)} className={fieldClass}>
          {available.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <button type='button' onClick={() => onChange([...conditions, newCondition(choice)])} className='inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'><Plus size={14} aria-hidden='true' />Add condition</button>
      </div>}
    </div>
  )
}

interface ConditionInputProps {
  condition: RuleCondition
  label: string
  problemId?: string
  onChange: (condition: RuleCondition) => void
}

function ConditionInput({ condition, label, problemId, onChange }: ConditionInputProps) {
  switch (condition.field) {
    case 'distance':
    case 'moving_time':
      return <NumberInput condition={condition} label={label} problemId={problemId} onChange={onChange} />
    case 'weekday':
      return (
        <fieldset className='flex flex-wrap gap-1.5' aria-describedby={problemId}>
          <legend className='sr-only'>{label}</legend>
          {weekdays.map(([day, short, long]) => {
            const checked = condition.value.includes(day)
            return (
              <label key={day} title={long} className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-orange-600 ${checked ? 'border-orange-600 bg-orange-600 text-white' : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'}`}>
                <input type='checkbox' className='sr-only' aria-label={long} checked={checked} onChange={() => onChange({ ...condition, value: checked ? condition.value.filter((d) => d !== day) : [...condition.value, day].sort((a, b) => a - b) })} />
                {short}
              </label>
            )
          })}
        </fieldset>
      )
    case 'start_time':
      return (
        <span className='flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-400'>
          <input type='time' aria-label='Starts at or after' aria-describedby={problemId} value={condition.value[0]} onChange={(e) => onChange({ ...condition, value: [e.target.value, condition.value[1]] })} className={fieldClass} />
          to
          <input type='time' aria-label='Starts before' aria-describedby={problemId} value={condition.value[1]} onChange={(e) => onChange({ ...condition, value: [condition.value[0], e.target.value] })} className={fieldClass} />
          <span className='w-full text-xs text-slate-500 dark:text-slate-400'>The activity’s local start time. A later “from” than “to”, such as 22:00 to 05:00, runs past midnight.</span>
        </span>
      )
    case 'trainer':
    case 'commute':
    case 'manual':
      return (
        <select aria-label={label} value={condition.value ? 'yes' : 'no'} onChange={(e) => onChange({ ...condition, value: e.target.value === 'yes' })} className={fieldClass}>
          <option value='yes'>Yes</option>
          <option value='no'>No</option>
        </select>
      )
    case 'device_name':
      return <input aria-label={label} aria-describedby={problemId} value={condition.value} maxLength={60} placeholder='e.g. Edge 540' onChange={(e) => onChange({ ...condition, value: e.target.value })} className={`${fieldClass} min-w-0 flex-1`} />
  }
}

function NumberInput({ condition, label, problemId, onChange }: ConditionInputProps & { condition: Extract<RuleCondition, { field: 'distance' | 'moving_time' }> }) {
  // Kept as text so a half-typed number such as "12." stays in the box.
  const [text, setText] = useState(String(condition.value))
  const distance = condition.field === 'distance'
  return (
    <span className='flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400'>
      <input type='number' inputMode={distance ? 'decimal' : 'numeric'} step={distance ? 0.01 : 1} min={distance ? 0.01 : 1} max={distance ? 1000 : 2880} aria-label={`${label} (${distance ? 'miles' : 'minutes'})`} aria-describedby={problemId} value={text}
        onChange={(e) => { setText(e.target.value); onChange({ ...condition, value: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value) }) }} className={`${fieldClass} w-28`} />
      {distance ? 'mi' : 'min'}
    </span>
  )
}
