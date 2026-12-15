import { Pencil, Pause, Play, Trash2, VolumeX, Type, Bike, ArrowRight, ArrowLeftRight, Gauge, Wrench, ChevronUp, ChevronDown } from 'lucide-react'
import type { AutomationSummary } from '../lib/api'
import { actionSummary, conditionSummary, kindOf, sportLabel } from '../lib/automations'

interface AutomationCardProps {
  automation: AutomationSummary
  configured: boolean
  busy: boolean
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
  /** Left out for the first rule (up) or the last (down). */
  onMoveUp?: () => void
  onMoveDown?: () => void
}

const outcomes = { applied: 'Activity updated', skipped: 'No change needed', failed: 'Attempt failed' }
const icons = { mute_activity: VolumeX, rename_activity: Type, mark_commute: Bike, set_sport_type: ArrowLeftRight, mark_trainer: Gauge, set_gear: Wrench }

export function AutomationCard({ automation, configured, busy, onToggle, onEdit, onDelete, onMoveUp, onMoveDown }: AutomationCardProps) {
  const conditions = automation.conditions ?? []
  const Icon = icons[automation.rule_type]
  const status = !configured ? 'Setup pending' : automation.enabled ? 'Active' : 'Paused'
  return (
    <article aria-labelledby={`automation-${automation.id}`} className='rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm sm:p-6'>
      <div className='flex items-start gap-3'>
        <div className='shrink-0 rounded-xl bg-orange-50 dark:bg-orange-950/40 p-3 text-orange-700 dark:text-orange-400'><Icon size={21} aria-hidden='true' /></div>
        <div className='min-w-0 flex-1'>
          <div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
            <h3 id={`automation-${automation.id}`} className='break-words text-lg font-semibold text-slate-900 dark:text-slate-100'>{automation.name}</h3>
            <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${configured && automation.enabled ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'}`}>{status}</span>
          </div>
          <p className='mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-400'>
            <span className='rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-1'>{sportLabel(automation.sport_type)}</span>
            <ArrowRight size={14} aria-hidden='true' />
            <span className='break-words'>{actionSummary(automation)}</span>
          </p>
          {conditions.length > 0 && <ul aria-label='Only when' className='mt-2 flex flex-wrap gap-1.5'>
            {conditions.map((condition) => <li key={kindOf(condition)} className='break-words rounded-md border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-xs text-slate-600 dark:text-slate-400'>{conditionSummary(condition)}</li>)}
          </ul>}
        </div>
      </div>
      <dl className='mt-6 grid grid-cols-2 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4'>
        <div><dt className='text-xs font-medium text-slate-500 dark:text-slate-400'>Activities checked</dt><dd className='mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100'>{automation.activities_checked.toLocaleString()}</dd></div>
        <div><dt className='text-xs font-medium text-slate-500 dark:text-slate-400'>Activities updated</dt><dd className='mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100'>{automation.activities_updated.toLocaleString()}</dd></div>
      </dl>
      <p className='mt-4 text-xs leading-relaxed text-slate-500 dark:text-slate-400'>
        {automation.last_run_at ? <>Last run: <time dateTime={automation.last_run_at}>{new Date(automation.last_run_at).toLocaleString()}</time>{automation.last_outcome && ` · ${outcomes[automation.last_outcome]}`}</> : 'Waiting for a new upload while this automation is active.'}
      </p>
      {automation.failed_activities > 0 && <p className='mt-3 text-sm text-red-700 dark:text-red-400'>{automation.failed_activities.toLocaleString()} {automation.failed_activities === 1 ? 'activity has' : 'activities have'} a failed attempt. Temporary failures retry automatically.</p>}
      <div className='mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 dark:border-slate-800 pt-4'>
        <button type='button' onClick={onEdit} disabled={busy} aria-label={`Edit ${automation.name}`} className='inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50'><Pencil size={14} aria-hidden='true' />Edit</button>
        <button type='button' onClick={onToggle} disabled={busy || (!configured && !automation.enabled)} aria-label={`${automation.enabled ? 'Pause' : 'Resume'} ${automation.name}`} className='inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50'>
          {automation.enabled ? <Pause size={14} aria-hidden='true' /> : <Play size={14} aria-hidden='true' />}{automation.enabled ? 'Pause' : 'Resume'}
        </button>
        {(onMoveUp || onMoveDown) && <span className='ml-auto flex items-center'>
          <button type='button' onClick={onMoveUp} disabled={busy || !onMoveUp} aria-label={`Move ${automation.name} up`} title='Run earlier' className='rounded-lg p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30'><ChevronUp size={16} aria-hidden='true' /></button>
          <button type='button' onClick={onMoveDown} disabled={busy || !onMoveDown} aria-label={`Move ${automation.name} down`} title='Run later' className='rounded-lg p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30'><ChevronDown size={16} aria-hidden='true' /></button>
        </span>}
        <button type='button' onClick={onDelete} disabled={busy} aria-label={`Delete ${automation.name}`} className={`${onMoveUp || onMoveDown ? '' : 'ml-auto '}rounded-lg p-2 text-slate-400 dark:text-slate-500 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50`}><Trash2 size={16} aria-hidden='true' /></button>
      </div>
    </article>
  )
}
