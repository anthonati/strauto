import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { getAutomationStats, type AutomationStats, type AutomationSummary, type StatsRange } from '../lib/api'

const ranges: { value: StatsRange, label: string, phrase: string }[] = [
  { value: '7d', label: '7d', phrase: 'in the last 7 days' },
  { value: '30d', label: '30d', phrase: 'in the last 30 days' },
  { value: '90d', label: '90d', phrase: 'in the last 13 weeks' },
  { value: '12m', label: '12m', phrase: 'in the last 12 months' },
]

const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches


function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

// Bucket starts are calendar dates; format them without shifting time zones.
function formatBucket(start: string, bucket: AutomationStats['bucket'], long = false) {
  const [year, month, day] = start.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const options: Intl.DateTimeFormatOptions = bucket === 'month'
    ? { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined, timeZone: 'UTC' }
    : { month: 'short', day: 'numeric', timeZone: 'UTC' }
  const label = date.toLocaleDateString(undefined, options)
  return bucket === 'week' && long ? `Week of ${label}` : label
}

interface AutomationChartProps {
  automations: AutomationSummary[]
  reloadKey: number
}

export default function AutomationChart({ automations, reloadKey }: AutomationChartProps) {
  const [range, setRange] = useState<StatsRange>('30d')
  const [stats, setStats] = useState<AutomationStats | null>(null)
  const [settled, setSettled] = useState({ key: '', error: '' })
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${range}:${reloadKey}:${attempt}`
  const loading = settled.key !== requestKey
  const error = loading ? '' : settled.error

  useEffect(() => {
    let active = true
    getAutomationStats(range, browserTimeZone())
      .then((data) => {
        if (!active) return
        setStats(data)
        setSettled({ key: requestKey, error: '' })
      })
      .catch((err: Error) => { if (active) setSettled({ key: requestKey, error: err.message }) })
    return () => { active = false }
  }, [range, requestKey])

  const config: ChartConfig = Object.fromEntries(automations.map((automation, index) => [
    `rule_${automation.id}`,
    { label: automation.name, color: `var(--chart-${(index % 5) + 1})` },
  ]))
  const data = (stats?.buckets ?? []).map((bucket) => ({
    label: formatBucket(bucket.start, stats!.bucket),
    longLabel: formatBucket(bucket.start, stats!.bucket, true),
    ...Object.fromEntries(automations.map((automation) => [`rule_${automation.id}`, bucket.by_rule[automation.id] ?? 0])),
  }))
  const phrase = ranges.find((item) => item.value === range)!.phrase
  const total = stats?.range === range ? stats.total : null
  const summary = total === null ? '' : `${total} ${total === 1 ? 'activity' : 'activities'} updated ${phrase}.`

  return (
    <section aria-labelledby='chart-title' className='rounded-xl border border-orange-100 dark:border-orange-900/40 bg-white dark:bg-slate-900 p-6 shadow-sm'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h2 id='chart-title' className='text-sm font-medium text-slate-500 dark:text-slate-400'>Successful automations</h2>
          <p className='mt-1 text-3xl font-bold text-slate-900 dark:text-slate-100' aria-live='polite'>
            {total ?? '–'}
            <span className='sr-only'> {summary}</span>
          </p>
          <p aria-hidden='true' className='text-sm text-slate-500 dark:text-slate-400'>activities updated {phrase}</p>
        </div>
        <div role='group' aria-label='Time range' className='flex rounded-lg border border-orange-100 dark:border-orange-900/40 p-0.5'>
          {ranges.map((item) => (
            <button
              key={item.value}
              type='button'
              aria-pressed={range === item.value}
              onClick={() => setRange(item.value)}
              className={`rounded-md px-2.5 py-1 text-sm font-medium transition-colors ${range === item.value ? 'bg-orange-500 text-white' : 'text-slate-600 dark:text-slate-400 hover:bg-orange-50 dark:hover:bg-orange-950/40'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className='mt-6' aria-busy={loading}>
        {error ? (
          <p role='alert' className='text-red-700 dark:text-red-400'>
            Could not load the chart. {error}{' '}
            <button type='button' onClick={() => setAttempt((n) => n + 1)} className='underline'>Try again</button>
          </p>
        ) : !stats || (loading && stats.range !== range) ? (
          <div role='status' className='h-52 animate-pulse rounded-lg bg-orange-50 dark:bg-orange-950/40'><span className='sr-only'>Loading chart…</span></div>
        ) : stats.total === 0 ? (
          <div className='flex h-52 items-center justify-center rounded-lg bg-orange-50/60 dark:bg-orange-950/30 text-center text-slate-500 dark:text-slate-400'>
            No activities updated {phrase}.
          </div>
        ) : (
          <>
            <ChartContainer config={config} className='h-52 w-full' aria-hidden='true'>
              <BarChart data={data} margin={{ left: -20, right: 4 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey='label' tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} />
                <ChartTooltip
                  cursor={{ fill: 'var(--chart-cursor)' }}
                  content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.longLabel} />}
                />
                {automations.map((automation, index) => (
                  <Bar
                    key={automation.id}
                    dataKey={`rule_${automation.id}`}
                    stackId='updates'
                    isAnimationActive={!reduceMotion}
                    fill={`var(--color-rule_${automation.id})`}
                    radius={index === automations.length - 1 ? [4, 4, 0, 0] : 0}
                  />
                ))}
              </BarChart>
            </ChartContainer>
            <table className='sr-only'>
              <caption>Activities updated per {stats.bucket}</caption>
              <thead><tr><th scope='col'>{stats.bucket === 'day' ? 'Date' : stats.bucket === 'week' ? 'Week' : 'Month'}</th><th scope='col'>Activities updated</th></tr></thead>
              <tbody>
                {stats.buckets.map((bucket) => (
                  <tr key={bucket.start}><td>{formatBucket(bucket.start, stats.bucket, true)}</td><td>{bucket.total}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  )
}
