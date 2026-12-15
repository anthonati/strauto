import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { getGear, type GearItem } from '../lib/api'

interface GearPickerProps {
  /** The selected gear ID, and its name for rules saved earlier. */
  value: string
  label: string
  inputClass: string
  onChange: (id: string, name: string) => void
}

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; access: boolean; gear: GearItem[] }

const optionLabel = (item: GearItem) => `${item.name}${item.retired ? ' (retired)' : ''}`

/**
 * Lists the athlete's bikes and shoes. Strava only shares them after the
 * athlete grants an extra permission, so this offers that step when needed.
 */
export function GearPicker({ value, label, inputClass, onChange }: GearPickerProps) {
  const [state, setState] = useState<State>({ status: 'loading' })

  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    getGear()
      .then((list) => { if (active) setState({ status: 'ready', ...list }) })
      .catch(() => { if (active) setState({ status: 'error' }) })
    return () => { active = false }
  }, [attempt])
  const load = () => { setState({ status: 'loading' }); setAttempt((n) => n + 1) }

  if (state.status === 'loading') return <p role='status' className='text-sm text-slate-500 dark:text-slate-400'>Loading your gear…</p>
  if (state.status === 'error') {
    return <p role='alert' className='text-sm text-red-700 dark:text-red-400'>Could not load your gear from Strava. <button type='button' onClick={load} className='font-medium underline underline-offset-4'>Try again</button></p>
  }
  if (!state.access) {
    return (
      <div className='rounded-xl border border-slate-200 dark:border-slate-800 p-4'>
        <p className='text-sm font-medium text-slate-800 dark:text-slate-200'>Connect your gear</p>
        {value && label && <p className='mt-1 text-sm text-slate-600 dark:text-slate-400'>Currently set to “{label}”.</p>}
        <p className='mt-1 text-sm text-slate-600 dark:text-slate-400'>To list your bikes and shoes, Strava needs you to let Strauto read your profile. You’ll come straight back here, and nothing else changes.</p>
        <a href='/api/auth_start?access=gear' className='mt-3 inline-flex items-center gap-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600'><ExternalLink size={14} aria-hidden='true' />Connect your gear</a>
      </div>
    )
  }
  if (state.gear.length === 0) {
    return <p className='text-sm text-slate-600 dark:text-slate-400'>No bikes or shoes were found in your Strava account. Add gear in Strava, then try again. <button type='button' onClick={load} className='font-medium underline underline-offset-4'>Reload gear</button></p>
  }
  const missing = value && !state.gear.some((item) => item.id === value)
  const bikes = state.gear.filter((item) => item.kind === 'bike')
  const shoes = state.gear.filter((item) => item.kind === 'shoe')
  return (
    <div>
      <label htmlFor='automation-gear' className='text-sm font-medium text-slate-800 dark:text-slate-200'>Use this gear</label>
      <select id='automation-gear' value={value} required onChange={(e) => onChange(e.target.value, state.gear.find((item) => item.id === e.target.value)?.name ?? '')} className={inputClass}>
        <option value='' disabled>Choose gear</option>
        {missing && <option value={value}>{label || 'Previous gear'} (no longer in Strava)</option>}
        {bikes.length > 0 && <optgroup label='Bikes'>{bikes.map((item) => <option key={item.id} value={item.id}>{optionLabel(item)}</option>)}</optgroup>}
        {shoes.length > 0 && <optgroup label='Shoes'>{shoes.map((item) => <option key={item.id} value={item.id}>{optionLabel(item)}</option>)}</optgroup>}
      </select>
      <p className='mt-2 text-sm text-slate-500 dark:text-slate-400'>{missing ? 'This gear was removed or renamed in Strava. Choose gear again.' : 'Matching activities are switched to this gear.'}</p>
    </div>
  )
}
