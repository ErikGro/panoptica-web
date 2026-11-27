import { comparatorSymbol } from './api'
import type { MetricInfo } from './api'

// Thresholds stay strings so a half-typed number ("0.", "-") doesn't fight the input.
export interface SettingsDraft {
  matchingMetric: string
  matchingThreshold: string
  decisionMetric: string | null
  decisionThreshold: string
}

interface Props {
  metrics: MetricInfo[]
  draft: SettingsDraft
  onChange: (draft: SettingsDraft) => void
}

export default function EvaluationSettingsControls({ metrics, draft, onChange }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-fg-muted">
      <Step
        label="Matching (MaxBipartiteMatching)"
        metrics={metrics}
        metricName={draft.matchingMetric}
        threshold={draft.matchingThreshold}
        onMetricChange={(name) => {
          if (name === null) throw new Error('The matching step always needs a metric')
          onChange({ ...draft, matchingMetric: name })
        }}
        onThresholdChange={(text) => onChange({ ...draft, matchingThreshold: text })}
        allowNone={false}
      />
      <Step
        label="Decision"
        metrics={metrics}
        metricName={draft.decisionMetric}
        threshold={draft.decisionThreshold}
        onMetricChange={(name) => onChange({ ...draft, decisionMetric: name })}
        onThresholdChange={(text) => onChange({ ...draft, decisionThreshold: text })}
        allowNone
      />
    </div>
  )
}

interface StepProps {
  label: string
  metrics: MetricInfo[]
  metricName: string | null
  threshold: string
  onMetricChange: (name: string | null) => void
  onThresholdChange: (text: string) => void
  allowNone: boolean
}

function Step({ label, metrics, metricName, threshold, onMetricChange, onThresholdChange, allowNone }: StepProps) {
  const metric = metrics.find((m) => m.name === metricName)
  return (
    <label className="flex items-center gap-2">
      <span className="font-medium text-fg">{label}</span>
      <select
        value={metricName ?? ''}
        onChange={(e) => onMetricChange(e.target.value === '' ? null : e.target.value)}
        className="rounded border border-line-strong bg-surface px-1.5 py-1"
      >
        {allowNone && <option value="">none</option>}
        {metrics.map((m) => (
          <option key={m.name} value={m.name} title={m.longName}>
            {m.name}
          </option>
        ))}
      </select>
      <span className="w-3 text-center">{metric ? comparatorSymbol(metric) : ''}</span>
      <input
        type="number"
        step="any"
        value={threshold}
        disabled={!metric}
        onChange={(e) => onThresholdChange(e.target.value)}
        className="w-20 rounded border border-line-strong bg-surface px-1.5 py-1 tabular-nums disabled:opacity-40"
      />
    </label>
  )
}
