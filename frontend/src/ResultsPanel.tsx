import type { ReactNode } from 'react'
import { comparatorSymbol } from './api'
import type { Criterion, EvalResult, Evaluation } from './api'

const DISPLAYED_KEYS = new Set([
  'n_ref_instances',
  'n_pred_instances',
  'tp',
  'fp',
  'fn',
  'prec',
  'rec',
  'rq',
  'sq',
  'sq_std',
  'pq',
  'sq_dsc',
  'sq_dsc_std',
  'pq_dsc',
  'sq_assd',
  'sq_assd_std',
  'sq_rvd',
  'sq_rvd_std',
  'global_bin_dsc',
  'global_bin_volume_pred',
  'global_bin_volume_ref',
  'instance_voxel_count_ref',
])

export default function ResultsPanel({ evaluation }: { evaluation: Evaluation | null }) {
  if (!evaluation) {
    return <p className="text-sm text-fg-faint">Draw both masks and click Evaluate.</p>
  }

  const result = evaluation.values
  const { matching, decision } = evaluation.config

  const count = (key: string) => formatValue(metric(result, key))
  const value = (key: string) => formatScore(metric(result, key))
  const area = (key: string) => formatArea(metric(result, key))
  const tp = count('tp')
  const fp = count('fp')
  const fn = count('fn')
  const otherKeys = Object.keys(result).filter((k) => !DISPLAYED_KEYS.has(k))

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(26rem,100%),1fr))] gap-x-8 gap-y-4">
      <Section title="Instances">
        <Line>
          reference = {count('n_ref_instances')}, prediction = {count('n_pred_instances')}
        </Line>
        <Line>
          TP = {tp}, FP = {fp}, FN = {fn} <span className="text-fg-faint">
            (matched by {criterionText(matching)}, decision {decision ? criterionText(decision) : 'none'})
          </span>
        </Line>
      </Section>

      <Section title="Detection">
        <Formula lhs="Precision" steps={['TP / (TP + FP)', `${tp} / (${tp} + ${fp})`]} value={value('prec')} />
        <Formula lhs="Recall" steps={['TP / (TP + FN)', `${tp} / (${tp} + ${fn})`]} value={value('rec')} />
        <Formula
          lhs="RQ"
          steps={['TP / (TP + 0.5·FP + 0.5·FN)', `${tp} / (${tp} + 0.5·${fp} + 0.5·${fn})`]}
          value={value('rq')}
          stacked
        />
      </Section>

      <Section title="Segmentation (IoU)">
        <Formula
          lhs="SQ"
          steps={[`mean IoU of matched pairs (TP = ${tp})`]}
          value={withStd(metric(result, 'sq'), metric(result, 'sq_std'))}
          stacked
        />
        <Formula lhs="PQ" steps={['SQ · RQ', `${value('sq')} · ${value('rq')}`]} value={value('pq')} />
      </Section>

      <Section title="Segmentation (Dice)">
        <Formula
          lhs="SQ_DSC"
          steps={['mean Dice of matched pairs']}
          value={withStd(metric(result, 'sq_dsc'), metric(result, 'sq_dsc_std'))}
          stacked
        />
        <Formula
          lhs="PQ_DSC"
          steps={['SQ_DSC · RQ', `${value('sq_dsc')} · ${value('rq')}`]}
          value={value('pq_dsc')}
        />
      </Section>

      <Section title="Matched-pair distances">
        <Formula
          lhs="ASSD"
          steps={['mean surface distance (px)']}
          value={withStd(metric(result, 'sq_assd'), metric(result, 'sq_assd_std'))}
        />
        <Formula
          lhs="RVD"
          steps={['relative volume difference']}
          value={withStd(metric(result, 'sq_rvd'), metric(result, 'sq_rvd_std'))}
        />
      </Section>

      <Section title="Global (binary, ignores instances)">
        <Formula lhs="Dice" steps={[]} value={value('global_bin_dsc')} />
        <Line>
          area prediction = {area('global_bin_volume_pred')}, area reference = {area('global_bin_volume_ref')}
        </Line>
        <Line>mean matched reference instance area = {area('instance_voxel_count_ref')}</Line>
      </Section>

      {otherKeys.length > 0 && (
        <Section title="Other">
          {otherKeys.map((k) => (
            <Line key={k}>
              {k} = {formatValue(result[k])}
            </Line>
          ))}
        </Section>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 border-b border-line pb-1 text-sm font-semibold text-fg">{title}</h3>
      <div className="space-y-1 font-mono text-[13px] text-fg-muted">{children}</div>
    </section>
  )
}

function Line({ children }: { children: ReactNode }) {
  return <div className="whitespace-pre-wrap">{children}</div>
}

// Stacked: each step on its own line, with the "=" aligned under the first one.
function Formula({ lhs, steps, value, stacked = false }: { lhs: string; steps: string[]; value: string; stacked?: boolean }) {
  const result = <strong className="font-semibold text-fg-strong">{value}</strong>
  if (!stacked) {
    return (
      <Line>
        {[lhs, ...steps].join(' = ')} = {result}
      </Line>
    )
  }
  const indent = ' '.repeat(lhs.length)
  return (
    <div>
      {steps.map((step, i) => (
        <Line key={i}>
          {i === 0 ? lhs : indent} = {step}
        </Line>
      ))}
      <Line>
        {steps.length === 0 ? lhs : indent} = {result}
      </Line>
    </div>
  )
}

function criterionText({ metric, threshold }: Criterion): string {
  return `${metric.name} ${comparatorSymbol(metric)} ${threshold}`
}

function withStd(mean: number | null, std: number | null): string {
  if (mean === null || std === null) return formatScore(mean)
  return `${formatScore(mean)} ± ${formatScore(std)}`
}

// Missing and null both mean panoptica could not compute the metric (null is NaN/inf from the server).
function metric(result: EvalResult, key: string): number | null {
  if (!Object.hasOwn(result, key)) return null
  const value = result[key]
  if (typeof value === 'string') throw new Error(`Expected a number for metric "${key}", got "${value}"`)
  return value
}

// JSON drops the int/float distinction, so scores are always shown with fixed precision (0.0 → "0.000").
function formatScore(v: number | null): string {
  return v === null ? '—' : v.toFixed(3)
}

function formatArea(v: number | null): string {
  return v === null ? '—' : `${formatValue(v)} px`
}

function formatValue(v: number | string | null | undefined): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(3)
  return v
}
