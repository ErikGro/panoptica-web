export type EvalResult = Record<string, number | string | null>

export interface MetricInfo {
  name: string
  longName: string
  increasing: boolean
}

export interface Criterion {
  metric: MetricInfo
  threshold: number
}

export interface EvaluationConfig {
  matching: Criterion
  decision: Criterion | null
}

export interface Evaluation {
  values: EvalResult
  config: EvaluationConfig
}

const SERVER_NOT_RUNNING_MESSAGE =
  'The API returned a non-JSON response. Make sure the panoptica server is running ' +
  '(`uv run panoptica-server`) and restart the Vite dev server so the /api proxy is active.'

export async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init)
  const text = await response.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(SERVER_NOT_RUNNING_MESSAGE)
  }
  if (!response.ok) {
    const message = isRecord(data) && typeof data.error === 'string' ? data.error : `Request failed (${response.status})`
    throw new Error(message)
  }
  return data
}

export function parseMetricList(data: unknown): MetricInfo[] {
  if (!isRecord(data) || !Array.isArray(data.metrics)) throw new Error('Malformed /api/metrics response')
  return data.metrics.map((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.name !== 'string' ||
      typeof entry.long_name !== 'string' ||
      typeof entry.increasing !== 'boolean'
    ) {
      throw new Error('Malformed metric in /api/metrics response')
    }
    return { name: entry.name, longName: entry.long_name, increasing: entry.increasing }
  })
}

export function parseEvalResult(data: unknown): EvalResult {
  if (!isRecord(data)) throw new Error('Malformed /api/evaluate response')
  const result: EvalResult = {}
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value !== 'number' && typeof value !== 'string') {
      throw new Error(`Unexpected value for "${key}" in /api/evaluate response`)
    }
    result[key] = value
  }
  return result
}

export function comparatorSymbol(metric: MetricInfo): string {
  return metric.increasing ? '≥' : '≤'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
