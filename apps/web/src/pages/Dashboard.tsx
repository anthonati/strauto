import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Activity, ArrowUpRight, Plus, RefreshCw, Sparkles } from 'lucide-react'
import { AutomationCard } from '../components/AutomationCard'
import { AutomationEditor } from '../components/AutomationEditor'
import { deleteAutomation, disconnect, getAutomations, reorderAutomations, saveAutomation, type AutomationDashboard, type AutomationDefinition, type AutomationSummary, type ConnectedAthlete } from '../lib/api'
import { runStatus, sportLabel, templates } from '../lib/automations'

const AutomationChart = lazy(() => import('../components/AutomationChart'))

interface DashboardProps {
  athlete: ConnectedAthlete
  onDisconnect: () => void
}

function definition(rule: AutomationDefinition): AutomationDefinition {
  return { id: rule.id, name: rule.name, rule_type: rule.rule_type, sport_type: rule.sport_type, action_value: rule.action_value, action_label: rule.action_label ?? '', conditions: rule.conditions ?? [], enabled: rule.enabled }
}

export function Dashboard({ athlete, onDisconnect }: DashboardProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [dashboard, setDashboard] = useState<AutomationDashboard | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editor, setEditor] = useState<{ key: number; rule: AutomationDefinition } | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const nextEditorKey = useRef(0)
  const addButton = useRef<HTMLButtonElement>(null)
  // Set when Strava sends the athlete back after the gear permission step.
  const [gearReturn] = useState(() => new URLSearchParams(window.location.search).get('gear'))

  useEffect(() => {
    let active = true
    getAutomations()
      .then((data) => { if (active) setDashboard(data) })
      .catch((err: Error) => { if (active) setLoadError(err.message) })
      .finally(() => { if (active) setRefreshing(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!gearReturn) return
    window.history.replaceState(null, '', window.location.pathname)
  }, [gearReturn])

  // After the gear permission step, reopen a gear rule so the athlete can finish it.
  const gearHandled = useRef(false)
  useEffect(() => {
    if (!dashboard || !gearReturn || gearHandled.current) return
    gearHandled.current = true
    if (gearReturn === 'connected' && dashboard.automations.length < dashboard.max_automations) {
      edit({ id: 0, name: '', rule_type: 'set_gear', sport_type: 'Ride', action_value: '', action_label: '', enabled: true })
      setMessage('Gear connected. Choose the gear for your automation.')
    } else if (gearReturn === 'declined') {
      setMessage('Gear access was not granted, so Strauto can’t list your bikes and shoes. Your other automations are unchanged.')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the dashboard first loads
  }, [dashboard, gearReturn])

  useEffect(() => {
    if (busy || editor) return
    let active = true
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      getAutomations()
        .then((data) => { if (active) { setDashboard(data); setLoadError('') } })
        .catch(() => { if (active) setLoadError('Automatic refresh failed. The counts below may be out of date.') })
    }, 30_000)
    return () => { active = false; window.clearInterval(interval) }
  }, [busy, editor])

  async function refresh() {
    setRefreshing(true)
    setLoadError('')
    setReloadKey((key) => key + 1)
    try { setDashboard(await getAutomations()) }
    catch (err) { setLoadError((err as Error).message) }
    finally { setRefreshing(false) }
  }

  function edit(rule: AutomationDefinition) {
    setError('')
    setMessage('')
    setEditor({ key: ++nextEditorKey.current, rule: { ...definition(rule), enabled: dashboard?.automation_configured ? rule.enabled : false } })
  }

  function closeEditor() {
    setEditor(null)
    setError('')
    requestAnimationFrame(() => addButton.current?.focus())
  }

  async function save(rule: AutomationDefinition) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await saveAutomation(definition(rule))
      setDashboard((previous) => {
        if (!previous) return previous
        const exists = previous.automations.some((item) => item.id === result.id)
        const created: AutomationSummary = { ...result, activities_checked: 0, activities_updated: 0, failed_activities: 0, last_run_at: null, last_outcome: null }
        return { ...previous, automations: exists ? previous.automations.map((item) => item.id === result.id ? { ...item, ...result } : item) : [...previous.automations, created], recent_runs: previous.recent_runs.map((run) => run.automation_id === result.id ? { ...run, automation_name: result.name } : run) }
      })
      closeEditor()
      setMessage(`${result.name} saved ${result.enabled ? 'and active' : 'paused'}.`)
    } catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }

  async function remove(rule: AutomationSummary) {
    if (!window.confirm(`Delete “${rule.name}” and its run history? Changes already made to Strava activities will remain.`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await deleteAutomation(rule.id)
      setDashboard((previous) => previous && ({ ...previous, automations: previous.automations.filter((item) => item.id !== rule.id), recent_runs: previous.recent_runs.filter((run) => run.automation_id !== rule.id) }))
      setMessage(`${rule.name} deleted.`)
    } catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }

  // Rules run top to bottom; when two change the same field, the higher one wins.
  async function move(index: number, offset: -1 | 1) {
    if (!dashboard) return
    const previous = dashboard.automations
    const order = [...previous]
    const [rule] = order.splice(index, 1)
    order.splice(index + offset, 0, rule)
    setBusy(true)
    setError('')
    setMessage('')
    setDashboard({ ...dashboard, automations: order })
    try {
      await reorderAutomations(order.map((item) => item.id))
      setMessage(`${rule.name} moved ${offset < 0 ? 'up' : 'down'}.`)
    } catch (err) {
      setDashboard((current) => current && ({ ...current, automations: previous }))
      setError((err as Error).message)
    } finally { setBusy(false) }
  }

  async function leave() {
    setBusy(true)
    setError('')
    try { await disconnect(); onDisconnect() }
    catch (err) { setError((err as Error).message); setBusy(false) }
  }

  const activeCount = dashboard?.automations.filter((item) => item.enabled).length ?? 0
  const unavailable = busy || refreshing || !!loadError || !dashboard
  const atLimit = !!dashboard && dashboard.automations.length >= dashboard.max_automations
  const totals = dashboard?.automations.reduce((total, rule) => ({ checked: total.checked + rule.activities_checked, updated: total.updated + rule.activities_updated, failed: total.failed + rule.failed_activities }), { checked: 0, updated: 0, failed: 0 })

  return (
    <main className='min-h-screen bg-[#faf9f6] dark:bg-slate-950 px-4 py-8 sm:px-6 sm:py-10'>
      <div className='mx-auto max-w-5xl'>
        <header className='mb-12 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6'>
          <a href='/' aria-label='Strauto home' className='flex items-center gap-2.5 text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100'><span className='rounded-xl bg-orange-600 p-2 text-white'><Activity size={22} aria-hidden='true' /></span>Strauto</a>
          <div className='text-right'><p className='text-sm font-medium text-slate-700 dark:text-slate-300'>{athlete.first_name} {athlete.last_name}</p><button onClick={leave} disabled={busy || refreshing} className='mt-1 text-xs text-slate-500 dark:text-slate-400 underline underline-offset-4 disabled:opacity-50'>Disconnect Strava</button></div>
        </header>
        <div className='mb-8 flex flex-wrap items-end justify-between gap-5'>
          <div><p className='mb-2 text-xs font-semibold uppercase tracking-widest text-orange-700 dark:text-orange-400'>Set it once. Keep moving.</p><h1 className='text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-4xl'>Your automations</h1><p className='mt-3 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400'>Choose what happens after an upload. A quieter feed, a familiar title, or a commute tagged for you.</p></div>
          <button ref={addButton} onClick={() => edit({ id: 0, name: '', rule_type: 'mute_activity', sport_type: 'WeightTraining', action_value: '', enabled: true })} disabled={unavailable || atLimit || !!editor} className='flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600 disabled:opacity-50'><Plus size={17} aria-hidden='true' />Add automation</button>
        </div>
        {totals && <section aria-label='Automation overview' className='mb-8'>
          <div className='mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400'><span>Across your automations · All time</span><span>Counted once per activity, per automation</span></div>
          <dl className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
            {[['Active rules', activeCount], ['Rule checks', totals.checked], ['Confirmed updates', totals.updated], ['Failed activity runs', totals.failed]].map(([label, value]) => <div key={label} className='rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4'><dt className='text-xs font-medium text-slate-500 dark:text-slate-400'>{label}</dt><dd className={`mt-2 text-3xl font-semibold tabular-nums ${label === 'Failed activity runs' && totals.failed > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'}`}>{value.toLocaleString()}</dd></div>)}
          </dl>
        </section>}
        {dashboard && dashboard.automations.length > 0 && (
          <div className='mb-8'>
            <Suspense fallback={<div className='h-80 animate-pulse rounded-xl border border-orange-100 dark:border-orange-900/40 bg-white dark:bg-slate-900' />}>
              <AutomationChart automations={dashboard.automations} reloadKey={reloadKey} />
            </Suspense>
          </div>
        )}
        {editor && <AutomationEditor key={editor.key} initial={editor.rule} configured={dashboard?.automation_configured ?? false} busy={busy} error={error} onSave={save} onCancel={closeEditor} />}
        <div role='status' className='mb-4 text-sm text-emerald-800 dark:text-emerald-300'>{message}</div>
        {!editor && error && <p role='alert' className='mb-4 text-sm text-red-700 dark:text-red-400'>{error}</p>}
        <div className='mb-4 flex items-center justify-between gap-4'>
          <div><p className='text-sm text-slate-500 dark:text-slate-400'>{dashboard ? `${activeCount} active · ${dashboard.automations.length - activeCount} paused` : 'Your rules'}</p>
            {dashboard && dashboard.automations.length > 1 && <p className='mt-1 text-xs text-slate-500 dark:text-slate-400'>Rules run in this order. If two change the same thing, the first one wins.</p>}</div>
          <button onClick={refresh} disabled={busy || refreshing || !!editor} className='flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50'><RefreshCw size={13} aria-hidden='true' />{refreshing ? 'Refreshing…' : 'Refresh history'}</button>
        </div>
        <div aria-busy={refreshing}>
          {!dashboard && refreshing && <p role='status' className='py-12 text-center text-slate-600 dark:text-slate-400'>Loading your automations…</p>}
          {loadError && <p role='alert' className='mb-4 text-sm text-red-700 dark:text-red-400'>Could not load automations. {loadError} Use Refresh history to try again.</p>}
          <div className='grid items-start gap-4 md:grid-cols-2'>
            {dashboard?.automations.map((automation, index, all) => <AutomationCard key={automation.id} automation={automation} configured={dashboard.automation_configured} busy={unavailable || !!editor} onToggle={() => save({ ...definition(automation), enabled: !automation.enabled })} onEdit={() => edit(automation)} onDelete={() => remove(automation)}
              onMoveUp={index > 0 ? () => move(index, -1) : undefined} onMoveDown={index < all.length - 1 ? () => move(index, 1) : undefined} />)}
          </div>
          {dashboard && dashboard.automations.length === 0 && <div className='rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-6 py-10 text-center'><Sparkles size={24} className='mx-auto mb-3 text-orange-600 dark:text-orange-400' aria-hidden='true' /><h2 className='text-lg font-semibold text-slate-900 dark:text-slate-100'>A little less work after your workout.</h2><p className='mt-2 text-sm text-slate-500 dark:text-slate-400'>Add your first automation, or start with an idea below.</p></div>}
        </div>
        {atLimit && <p className='mt-4 text-sm text-slate-500 dark:text-slate-400'>You have reached the limit of {dashboard?.max_automations} automations. Delete one to make room for a new rule.</p>}
        {dashboard && <section aria-labelledby='recent-heading' className='mt-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'>
          <div className='border-b border-slate-100 dark:border-slate-800 px-5 py-5 sm:px-6'><h2 id='recent-heading' className='font-semibold text-slate-900 dark:text-slate-100'>Recent runs</h2><p className='mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400'>Latest result for each activity and automation. Retries update the same entry. Refreshes every 30 seconds while you’re viewing the dashboard.</p></div>
          {dashboard.recent_runs.length === 0 ? <p className='px-6 py-8 text-center text-sm text-slate-500 dark:text-slate-400'>No runs yet. New uploads will appear here after an active rule checks them.</p> : <ul className='divide-y divide-slate-100 dark:divide-slate-800'>
            {dashboard.recent_runs.map((run) => <li key={`${run.automation_id}-${run.activity_id}`} className='flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6'>
              <div className='min-w-0'><p className='break-words text-sm font-medium text-slate-800 dark:text-slate-200'>{run.activity_name || 'Strava activity'}</p><p className='mt-1 text-xs text-slate-500 dark:text-slate-400'>{run.activity_sport_type && <>{sportLabel(run.activity_sport_type)} · </>}<span className='break-words'>{run.automation_name}</span> · <time dateTime={run.last_run_at}>{new Date(run.last_run_at).toLocaleString()}</time> · <a href={`https://www.strava.com/activities/${run.activity_id}`} target='_blank' rel='noopener noreferrer' className='underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-400'>View on Strava</a></p></div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${run.outcome === 'applied' ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300' : run.outcome === 'failed' ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-400' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'}`}>{runStatus(run)}</span>
            </li>)}
          </ul>}
        </section>}
        {!editor && <section aria-labelledby='templates-heading' className='mt-10'>
          <h2 id='templates-heading' className='text-sm font-semibold text-slate-800 dark:text-slate-200'>Start with an idea</h2><p className='mt-1 text-xs text-slate-500 dark:text-slate-400'>Choose a starting point, then make it yours before saving.</p>
          <div className='mt-4 grid gap-3 sm:grid-cols-3'>{templates.map((template) => <button key={template.label} onClick={() => edit(template.rule)} disabled={unavailable || atLimit} className='group rounded-xl border border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60 p-4 text-left hover:border-orange-300 dark:hover:border-orange-700 hover:bg-white dark:hover:bg-slate-900 focus-visible:outline-orange-600 disabled:opacity-50'><span className='flex items-center justify-between gap-2 text-sm font-medium text-slate-800 dark:text-slate-200'>{template.label}<ArrowUpRight size={15} className='shrink-0 text-slate-400 dark:text-slate-500 group-hover:text-orange-600 dark:group-hover:text-orange-400' aria-hidden='true' /></span><span className='mt-2 block text-xs leading-relaxed text-slate-500 dark:text-slate-400'>{template.description}</span></button>)}</div>
        </section>}
        <footer className='mt-10 space-y-2 border-t border-slate-200 dark:border-slate-800 pt-5 text-xs leading-relaxed text-slate-500 dark:text-slate-400'>
          <p>Each activity counts once per automation. Editing or pausing keeps its history. Changes already made in Strava are not undone.</p>
          <p>Muting happens after upload, so activities may appear briefly in feeds. It does not change who can see them on your profile.</p>
        </footer>
      </div>
    </main>
  )
}
