import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, RefCallback, RefObject } from 'react'
import { Stage, Layer, Image as KonvaImage, Line, Circle, Rect, RegularPolygon, Star, Transformer } from 'react-konva'
import type { KonvaNodeEvents } from 'react-konva'
import type Konva from 'konva'
import ResultsPanel from './ResultsPanel'
import EvaluationSettingsControls from './EvaluationSettings'
import type { SettingsDraft } from './EvaluationSettings'
import { fetchJson, parseEvalResult, parseMetricList } from './api'
import type { Criterion, Evaluation, EvaluationConfig, MetricInfo } from './api'

type MaskId = 'pred' | 'ref'
type ShapeKind = 'circle' | 'square' | 'triangle' | 'star'
type Tool = 'brush' | 'eraser' | 'shape' | 'select'

interface BaseItem {
  id: string
  x: number
  y: number
  rotation: number
  scaleX: number
  scaleY: number
}
interface StrokeItem extends BaseItem {
  kind: 'stroke'
  points: number[]
  size: number
}
interface ShapeItem extends BaseItem {
  kind: ShapeKind
  radius: number
}
type Item = StrokeItem | ShapeItem

interface Snapshot {
  pred: Item[]
  ref: Item[]
}

const PRED_COLOR = '#EDBC4F' // prediction — gold
const REF_COLOR = '#4D9CC8' // reference — blue
// Selection handles are drawn by Konva, so they can't use the CSS colour tokens.
const SELECTION_COLORS = {
  light: { stroke: '#1e293b', fill: '#ffffff' },
  dark: { stroke: '#e2e8f0', fill: '#1e293b' },
}
const MASK_ACTIVE_STYLE: Record<MaskId, CSSProperties> = {
  pred: { backgroundColor: PRED_COLOR, color: '#1e293b' },
  ref: { backgroundColor: REF_COLOR, color: '#ffffff' },
}
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_STAGE_WIDTH = 700
const MAX_STAGE_HEIGHT = 600
const DEFAULT_STAGE_SIZE = { width: 700, height: 500 }
const TOOLBAR_WIDTH = 192 // must match md:w-48 on the toolbar
const ROW_GAP = 16
const MAX_HISTORY = 50
const DEFAULT_SHAPE_RADIUS = 30 // size of a shape created by a click (no drag)
const DEFAULT_SETTINGS_DRAFT: SettingsDraft = {
  matchingMetric: 'IOU',
  matchingThreshold: '0.5',
  decisionMetric: 'IOU',
  decisionThreshold: '0.5',
}

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [stageSize, setStageSize] = useState(DEFAULT_STAGE_SIZE)

  const [activeMask, setActiveMask] = useState<MaskId>('pred')
  const [tool, setTool] = useState<Tool>('shape')
  const [shapeKind, setShapeKind] = useState<ShapeKind>('star')
  const [brushSize, setBrushSize] = useState(24)

  const [predLines, setPredLines] = useState<Item[]>([])
  const [refLines, setRefLines] = useState<Item[]>([])

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [undoStack, setUndoStack] = useState<Snapshot[]>([])
  const [redoStack, setRedoStack] = useState<Snapshot[]>([])

  const [result, setResult] = useState<Evaluation | null>(null)
  const [metrics, setMetrics] = useState<MetricInfo[] | null>(null)
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft>(DEFAULT_SETTINGS_DRAFT)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const stageRef = useRef<Konva.Stage>(null)
  const canvasColumnRef = useRef<HTMLDivElement>(null)
  const selectionColors = SELECTION_COLORS[usePrefersDark() ? 'dark' : 'light']
  const canvasColumnWidth = useElementWidth(canvasColumnRef)
  // The stage keeps its logical size (the mask resolution); only its display shrinks to fit.
  const displayScale = canvasColumnWidth === null ? 1 : Math.min(1, canvasColumnWidth / stageSize.width)
  const displayWidth = stageSize.width * displayScale
  const displayHeight = stageSize.height * displayScale
  const predLayerRef = useRef<Konva.Layer>(null)
  const refLayerRef = useRef<Konva.Layer>(null)
  const uiLayerRef = useRef<Konva.Layer>(null)
  const cursorRef = useRef<Konva.Circle>(null)
  const shapePreviewRef = useRef<Konva.Shape | null>(null)
  const setShapePreviewNode = useCallback((node: Konva.Shape | null) => {
    shapePreviewRef.current = node
  }, [])
  const transformerRef = useRef<Konva.Transformer>(null)
  const isDrawing = useRef(false)
  const isErasing = useRef(false)
  const isShaping = useRef(false)
  const erasedThisGesture = useRef(false)
  const strokeSeq = useRef(0)
  const dragStart = useRef<Map<string, { x: number; y: number }> | null>(null)

  const setActiveLines = activeMask === 'pred' ? setPredLines : setRefLines
  const activeLines = activeMask === 'pred' ? predLines : refLines
  const activeColor = activeMask === 'pred' ? PRED_COLOR : REF_COLOR

  function nextId(): string {
    strokeSeq.current += 1
    return `s${strokeSeq.current}`
  }

  function newStroke(points: number[], size: number): StrokeItem {
    return { id: nextId(), kind: 'stroke', points, size, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }
  }

  function newShape(kind: ShapeKind, x: number, y: number): ShapeItem {
    return { id: nextId(), kind, x, y, radius: DEFAULT_SHAPE_RADIUS, rotation: 0, scaleX: 1, scaleY: 1 }
  }

  // Selection is scoped to the active mask, so changing mask/tool clears it.
  function changeMask(m: MaskId) {
    setActiveMask(m)
    setSelectedIds([])
  }

  function changeTool(t: Tool) {
    setTool(t)
    setSelectedIds([])
    // The brush/eraser hover cursor only applies to those tools.
    if (t !== 'brush' && t !== 'eraser') {
      cursorRef.current?.visible(false)
      uiLayerRef.current?.batchDraw()
    }
  }

  // ---- history -------------------------------------------------------------
  function pushHistory() {
    setUndoStack((prev) => {
      const next = [...prev, { pred: predLines, ref: refLines }]
      return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next
    })
    setRedoStack([])
  }

  function undo() {
    if (undoStack.length === 0) return
    const snap = undoStack[undoStack.length - 1]
    setRedoStack((r) => [...r, { pred: predLines, ref: refLines }])
    setUndoStack((u) => u.slice(0, -1))
    setPredLines(snap.pred)
    setRefLines(snap.ref)
    setSelectedIds([])
  }

  function redo() {
    if (redoStack.length === 0) return
    const snap = redoStack[redoStack.length - 1]
    setUndoStack((u) => [...u, { pred: predLines, ref: refLines }])
    setRedoStack((r) => r.slice(0, -1))
    setPredLines(snap.pred)
    setRefLines(snap.ref)
    setSelectedIds([])
  }

  // ---- selection helpers ---------------------------------------------------
  // Runs on press, before Konva starts a drag, so the pressed item can be dragged right away.
  function selectOnPress(id: string, shift: boolean) {
    setSelectedIds((prev) => {
      if (shift) return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      return prev.includes(id) ? prev : [id]
    })
  }

  // Konva fires click only when the press didn't turn into a drag.
  function narrowSelectionOnClick(id: string, shift: boolean) {
    if (shift) return
    setSelectedIds((prev) => (prev.length > 1 && prev.includes(id) ? [id] : prev))
  }

  function commitNodeAttrs(ids: string[]) {
    const stage = stageRef.current
    if (!stage) return
    setActiveLines((prev) =>
      prev.map((s) => {
        if (!ids.includes(s.id)) return s
        const node = stage.findOne('#' + s.id)
        if (!node) return s
        return {
          ...s,
          x: node.x(),
          y: node.y(),
          rotation: node.rotation(),
          scaleX: node.scaleX(),
          scaleY: node.scaleY(),
        }
      }),
    )
  }

  function deleteSelection() {
    if (selectedIds.length === 0) return
    pushHistory()
    setActiveLines((prev) => prev.filter((s) => !selectedIds.includes(s.id)))
    setSelectedIds([])
  }

  // ---- drawing / pointer ---------------------------------------------------
  // Eraser: delete whole active-mask strokes under the pointer (hit-test via Konva).
  function eraseAtPointer() {
    const stage = stageRef.current
    const pos = stage?.getPointerPosition()
    if (!stage || !pos) return
    const id = stage.getIntersection(pos)?.id()
    if (!id || !activeLines.some((s) => s.id === id)) return
    if (!erasedThisGesture.current) {
      pushHistory()
      erasedThisGesture.current = true
    }
    setActiveLines((prev) => prev.filter((s) => s.id !== id))
  }

  function handlePointerDown(e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    if (tool === 'select') {
      if (e.target === e.target.getStage()) setSelectedIds([])
      return
    }
    if (tool === 'eraser') {
      isErasing.current = true
      erasedThisGesture.current = false
      eraseAtPointer()
      return
    }
    const pos = stageRef.current?.getRelativePointerPosition()
    if (!pos) return
    pushHistory()
    if (tool === 'shape') {
      isShaping.current = true
      shapePreviewRef.current?.visible(false)
      uiLayerRef.current?.batchDraw()
      setActiveLines((prev) => [...prev, newShape(shapeKind, pos.x, pos.y)])
      return
    }
    isDrawing.current = true
    // Duplicate the point so a click (no drag) paints a round dot.
    setActiveLines((prev) => [...prev, newStroke([pos.x, pos.y, pos.x, pos.y], brushSize)])
  }

  function handlePointerMove() {
    const pos = stageRef.current?.getRelativePointerPosition()
    const cursor = cursorRef.current
    if (cursor && pos && (tool === 'brush' || tool === 'eraser')) {
      cursor.position({ x: pos.x, y: pos.y })
      cursor.visible(true)
      uiLayerRef.current?.batchDraw()
    }
    const preview = shapePreviewRef.current
    if (preview && pos && tool === 'shape' && !isShaping.current) {
      preview.position({ x: pos.x, y: pos.y })
      preview.visible(true)
      uiLayerRef.current?.batchDraw()
    }
    if (tool === 'eraser') {
      if (isErasing.current) eraseAtPointer()
      return
    }
    if (isShaping.current && pos) {
      // Grows from the default size by the distance dragged from the press point.
      setActiveLines((prev) => {
        if (prev.length === 0) return prev
        const last = prev[prev.length - 1]
        if (last.kind === 'stroke') return prev
        const radius = DEFAULT_SHAPE_RADIUS + Math.hypot(pos.x - last.x, pos.y - last.y)
        return [...prev.slice(0, -1), { ...last, radius }]
      })
      return
    }
    if (!isDrawing.current || !pos) return
    setActiveLines((prev) => {
      if (prev.length === 0) return prev
      const last = prev[prev.length - 1]
      if (last.kind !== 'stroke') return prev
      const updated: StrokeItem = { ...last, points: [...last.points, pos.x, pos.y] }
      return [...prev.slice(0, -1), updated]
    })
  }

  function handlePointerUp() {
    isDrawing.current = false
    isErasing.current = false
    isShaping.current = false
  }

  function handlePointerLeave() {
    isDrawing.current = false
    isErasing.current = false
    isShaping.current = false
    cursorRef.current?.visible(false)
    shapePreviewRef.current?.visible(false)
    uiLayerRef.current?.batchDraw()
  }

  // ---- move / transform (select mode) --------------------------------------
  function handleDragStart(draggedId: string) {
    if (tool !== 'select') return
    // NB: no setState here — re-rendering mid-gesture breaks the drag/Transformer.
    const stage = stageRef.current
    const map = new Map<string, { x: number; y: number }>()
    if (stage) {
      for (const id of new Set([...selectedIds, draggedId])) {
        const node = stage.findOne('#' + id)
        if (node) map.set(id, { x: node.x(), y: node.y() })
      }
    }
    dragStart.current = map
  }

  function handleDragMove(e: Konva.KonvaEventObject<DragEvent>, draggedId: string) {
    if (tool !== 'select') return
    const stage = stageRef.current
    const start = dragStart.current
    if (!stage || !start) return
    const draggedStart = start.get(draggedId)
    if (!draggedStart) return
    const dx = e.target.x() - draggedStart.x
    const dy = e.target.y() - draggedStart.y
    for (const [id, s] of start) {
      if (id === draggedId) continue
      stage.findOne('#' + id)?.position({ x: s.x + dx, y: s.y + dy })
    }
  }

  function handleDragEnd(draggedId: string) {
    if (tool !== 'select') return
    // predLines/refLines are still the pre-gesture state here, so snapshot now.
    pushHistory()
    commitNodeAttrs([...new Set([...(dragStart.current?.keys() ?? []), draggedId])])
    dragStart.current = null
  }

  function handleTransformEnd() {
    pushHistory()
    commitNodeAttrs(selectedIds)
  }

  // ---- image / clear -------------------------------------------------------
  function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-selecting the same file
    if (!file) return
    if (file.size > MAX_IMAGE_BYTES) {
      setError('Image exceeds the 10 MB limit.')
      return
    }
    setError(null)
    const url = URL.createObjectURL(file)
    const img = new window.Image()
    img.onload = () => {
      const scale = Math.min(1, MAX_STAGE_WIDTH / img.width, MAX_STAGE_HEIGHT / img.height)
      setStageSize({ width: Math.round(img.width * scale), height: Math.round(img.height * scale) })
      setImage(img)
      URL.revokeObjectURL(url)
    }
    img.src = url
  }

  function removeImage() {
    setImage(null)
    setStageSize(DEFAULT_STAGE_SIZE)
  }

  function clearActiveMask() {
    pushHistory()
    setActiveLines([])
    setSelectedIds([])
  }

  function clearAll() {
    setPredLines([])
    setRefLines([])
    setImage(null)
    setStageSize(DEFAULT_STAGE_SIZE)
    setResult(null)
    setError(null)
    setSelectedIds([])
    setUndoStack([])
    setRedoStack([])
  }

  // ---- effects -------------------------------------------------------------
  useEffect(() => {
    fetchJson('/api/metrics')
      .then((data) => setMetrics(parseMetricList(data)))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
  }, [])

  // Hide the hover cursor until the pointer first enters the canvas.
  useEffect(() => {
    cursorRef.current?.visible(false)
    uiLayerRef.current?.batchDraw()
  }, [])

  // Keep the Transformer attached to the currently selected nodes.
  useEffect(() => {
    const tr = transformerRef.current
    const stage = stageRef.current
    if (!tr || !stage) return
    const nodes =
      tool === 'select'
        ? selectedIds
            .map((id) => stage.findOne('#' + id))
            .filter((n): n is Konva.Node => Boolean(n))
        : []
    tr.nodes(nodes)
    tr.getLayer()?.batchDraw()
  }, [selectedIds, tool, predLines, refLines, activeMask])

  // Keyboard shortcuts — bound once, always reading the latest handlers.
  const latestRef = useRef({ undo, redo, deleteSelection, tool })
  useEffect(() => {
    latestRef.current = { undo, redo, deleteSelection, tool }
  })
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      if (mod && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) latestRef.current.redo()
        else latestRef.current.undo()
      } else if (mod && key === 'y') {
        e.preventDefault()
        latestRef.current.redo()
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && latestRef.current.tool === 'select') {
        e.preventDefault()
        latestRef.current.deleteSelection()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ---- evaluate ------------------------------------------------------------
  async function handleEvaluate() {
    const stage = stageRef.current
    const predLayer = predLayerRef.current
    const refLayer = refLayerRef.current
    if (!stage || !predLayer || !refLayer) return
    if (predLines.length === 0 && refLines.length === 0) {
      setError('Draw at least one mask before evaluating.')
      return
    }
    let config: EvaluationConfig
    try {
      config = configFromDraft(settingsDraft, metrics)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [predUrl, refUrl] = exportLayersAtLogicalSize(stage, [predLayer, refLayer], stageSize)
      const [predBlob, refBlob] = await Promise.all([
        fetch(predUrl).then((r) => r.blob()),
        fetch(refUrl).then((r) => r.blob()),
      ])
      const form = new FormData()
      form.append('prediction', predBlob, 'prediction.png')
      form.append('reference', refBlob, 'reference.png')
      form.append('matching_metric', config.matching.metric.name)
      form.append('matching_threshold', String(config.matching.threshold))
      if (config.decision) {
        form.append('decision_metric', config.decision.metric.name)
        form.append('decision_threshold', String(config.decision.threshold))
      }
      const data = await fetchJson('/api/evaluate', { method: 'POST', body: form })
      setResult({ values: parseEvalResult(data), config })
    } catch (err) {
      setResult(null)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  // ---- render helpers ------------------------------------------------------
  function renderItem(s: Item, color: string) {
    const selectable = tool === 'select'
    // Props shared by every item (transform, selection, drag).
    const common = {
      id: s.id,
      x: s.x,
      y: s.y,
      rotation: s.rotation,
      scaleX: s.scaleX,
      scaleY: s.scaleY,
      opacity: 0.5,
      draggable: selectable,
      onMouseDown: (e: Konva.KonvaEventObject<MouseEvent>) => {
        if (!selectable) return
        e.cancelBubble = true
        selectOnPress(s.id, e.evt.shiftKey)
      },
      onTouchStart: (e: Konva.KonvaEventObject<TouchEvent>) => {
        if (!selectable) return
        e.cancelBubble = true
        selectOnPress(s.id, false)
      },
      onClick: (e: Konva.KonvaEventObject<MouseEvent>) => {
        if (!selectable) return
        e.cancelBubble = true
        narrowSelectionOnClick(s.id, e.evt.shiftKey)
      },
      onTap: (e: Konva.KonvaEventObject<Event>) => {
        if (!selectable) return
        e.cancelBubble = true
        narrowSelectionOnClick(s.id, false)
      },
      onDragStart: () => handleDragStart(s.id),
      onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => handleDragMove(e, s.id),
      onDragEnd: () => handleDragEnd(s.id),
    }
    if (s.kind === 'stroke') {
      return (
        <Line
          key={s.id}
          {...common}
          points={s.points}
          stroke={color}
          strokeWidth={s.size}
          lineCap="round"
          lineJoin="round"
          hitStrokeWidth={Math.max(s.size, 12)}
        />
      )
    }
    return <ShapeNode key={s.id} kind={s.kind} radius={s.radius} {...common} fill={color} />
  }

  const choiceClass = (active: boolean) =>
    `rounded px-3 py-1.5 text-sm ${active ? 'bg-selected text-on-selected' : 'bg-inset text-fg-muted'}`

  const toolBtn = (t: Tool, label: string) => (
    <button onClick={() => changeTool(t)} className={choiceClass(tool === t)}>
      {label}
    </button>
  )

  const shapeBtn = (kind: ShapeKind, label: string) => (
    <button
      onClick={() => setShapeKind(kind)}
      className={choiceClass(shapeKind === kind)}
      aria-label={kind}
    >
      {label}
    </button>
  )

  const maskHalf = (mask: MaskId, label: string) => (
    <span
      className={`flex-1 rounded-sm px-1 py-1 ${activeMask === mask ? '' : 'text-fg-muted'}`}
      style={activeMask === mask ? MASK_ACTIVE_STYLE[mask] : undefined}
    >
      {label}
    </span>
  )

  return (
    <div className="min-h-screen bg-page p-4 text-fg md:p-6">
      <div className="mx-auto space-y-4" style={{ maxWidth: TOOLBAR_WIDTH + ROW_GAP + MAX_STAGE_WIDTH }}>
        <header>
          <h1 className="text-2xl font-semibold">Panoptica Playground</h1>
          <p className="text-sm text-fg-subtle">
            Draw a{' '}
            <span className="font-medium" style={{ color: PRED_COLOR }}>
              prediction
            </span>{' '}
            and a{' '}
            <span className="font-medium" style={{ color: REF_COLOR }}>
              reference
            </span>{' '}
            mask, choose how instances are matched, and see the metrics panoptica computes.
          </p>
        </header>

        <div className="flex flex-col md:flex-row" style={{ gap: ROW_GAP }}>
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3 shadow-sm md:w-48 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:gap-3">
            <button
              role="switch"
              aria-checked={activeMask === 'ref'}
              aria-label="Draw on the reference mask"
              onClick={() => changeMask(activeMask === 'pred' ? 'ref' : 'pred')}
              className="flex rounded bg-inset p-1 text-sm font-medium"
            >
              {maskHalf('pred', 'Prediction')}
              {maskHalf('ref', 'Reference')}
            </button>

            <div className="grid grid-cols-4 gap-1 md:grid-cols-2">
              {toolBtn('shape', 'Shape')}
              {toolBtn('brush', 'Brush')}
              {toolBtn('eraser', 'Eraser')}
              {toolBtn('select', 'Select')}
            </div>

            <div className="flex min-h-[4.5rem] w-full flex-col justify-center gap-1 rounded bg-page p-2 text-xs text-fg-subtle">
              {tool === 'brush' && (
                <label className="flex flex-col gap-1 text-sm text-fg-muted">
                  <span className="flex justify-between">
                    Size
                    <span className="tabular-nums">{brushSize}</span>
                  </span>
                  <input
                    type="range"
                    min={2}
                    max={80}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                  />
                </label>
              )}
              {tool === 'shape' && (
                <>
                  <div className="grid grid-cols-4 gap-1">
                    {shapeBtn('star', '★')}
                    {shapeBtn('circle', '●')}
                    {shapeBtn('square', '■')}
                    {shapeBtn('triangle', '▲')}
                  </div>
                  <p>Drag on the canvas to set the size.</p>
                </>
              )}
              {tool === 'eraser' && <p>Click a stroke or shape to delete it.</p>}
              {tool === 'select' && <p>Drag to move. Click to select, Shift+click to add, Delete to remove.</p>}
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                onClick={undo}
                disabled={undoStack.length === 0}
                className="rounded bg-inset px-3 py-1.5 text-sm text-fg-muted hover:bg-inset-hover disabled:opacity-40"
              >
                Undo
              </button>
              <button
                onClick={redo}
                disabled={redoStack.length === 0}
                className="rounded bg-inset px-3 py-1.5 text-sm text-fg-muted hover:bg-inset-hover disabled:opacity-40"
              >
                Redo
              </button>
            </div>

            <div className="flex gap-1 md:flex-col">
              <button
                onClick={clearActiveMask}
                className="rounded bg-inset px-3 py-1.5 text-sm text-fg-muted hover:bg-inset-hover"
              >
                Clear active mask
              </button>

              <label className="cursor-pointer rounded bg-inset px-3 py-1.5 text-center text-sm text-fg-muted hover:bg-inset-hover">
                Load image
                <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
              </label>

              <button
                onClick={removeImage}
                disabled={image === null}
                className="rounded bg-inset px-3 py-1.5 text-sm text-fg-muted hover:bg-inset-hover disabled:opacity-40"
              >
                Remove image
              </button>

              <button
                onClick={clearAll}
                className="rounded bg-inset px-3 py-1.5 text-sm text-fg-muted hover:bg-inset-hover"
              >
                Reset
              </button>
            </div>

            <button
              onClick={handleEvaluate}
              disabled={loading}
              className="w-full rounded bg-emerald-600 px-4 py-1.5 md:mt-auto text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {loading ? 'Evaluating…' : 'Evaluate'}
            </button>
          </div>

          {/* Canvas */}
          <div ref={canvasColumnRef} className="min-w-0 flex-1">
            <div
              className="flex justify-center overflow-hidden rounded-lg bg-inset shadow-sm ring-1 ring-line-strong"
              style={{ height: displayHeight, touchAction: 'none' }}
            >
              <Stage
                ref={stageRef}
                width={displayWidth}
                height={displayHeight}
                scaleX={displayScale}
                scaleY={displayScale}
                onMouseDown={handlePointerDown}
                onMouseMove={handlePointerMove}
                onMouseUp={handlePointerUp}
                onMouseLeave={handlePointerLeave}
                onTouchStart={handlePointerDown}
                onTouchMove={handlePointerMove}
                onTouchEnd={handlePointerUp}
                className={`bg-surface ${tool === 'select' ? 'cursor-default' : 'cursor-crosshair'}`}
              >
                <Layer listening={false}>
                  {image && <KonvaImage image={image} width={stageSize.width} height={stageSize.height} />}
                </Layer>
                <Layer
                  ref={predLayerRef}
                  listening={(tool === 'select' || tool === 'eraser') && activeMask === 'pred'}
                >
                  {predLines.map((s) => renderItem(s, PRED_COLOR))}
                </Layer>
                <Layer
                  ref={refLayerRef}
                  listening={(tool === 'select' || tool === 'eraser') && activeMask === 'ref'}
                >
                  {refLines.map((s) => renderItem(s, REF_COLOR))}
                </Layer>
                <Layer ref={uiLayerRef}>
                  <Circle
                    ref={cursorRef}
                    radius={tool === 'eraser' ? 9 : brushSize / 2}
                    fill={tool === 'eraser' ? undefined : activeColor}
                    stroke={tool === 'eraser' ? '#ef4444' : undefined}
                    strokeWidth={tool === 'eraser' ? 2 : 0}
                    opacity={tool === 'eraser' ? 0.9 : 0.45}
                    listening={false}
                  />
                  {tool === 'shape' && (
                    <ShapeNode
                      key={`preview-${shapeKind}`}
                      ref={setShapePreviewNode}
                      kind={shapeKind}
                      radius={DEFAULT_SHAPE_RADIUS}
                      fill={activeColor}
                      opacity={0.45}
                      listening={false}
                      visible={false}
                    />
                  )}
                  <Transformer
                    ref={transformerRef}
                    rotateEnabled
                    resizeEnabled
                    ignoreStroke={false}
                    borderStroke={selectionColors.stroke}
                    borderDash={[4, 4]}
                    anchorStroke={selectionColors.stroke}
                    anchorFill={selectionColors.fill}
                    anchorSize={8}
                    onTransformEnd={handleTransformEnd}
                  />
                </Layer>
              </Stage>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</div>
        )}

        {/* Results */}
        <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <h2 className="text-lg font-semibold text-fg-strong">Result</h2>
            {metrics && (
              <EvaluationSettingsControls metrics={metrics} draft={settingsDraft} onChange={setSettingsDraft} />
            )}
          </div>
          <div className={loading ? 'opacity-50 transition-opacity' : 'transition-opacity'}>
            <ResultsPanel evaluation={result} />
          </div>
        </div>
      </div>
    </div>
  )
}

function configFromDraft(draft: SettingsDraft, metrics: MetricInfo[] | null): EvaluationConfig {
  if (!metrics) throw new Error('The metric list has not loaded from the server yet.')
  return {
    matching: criterionFromDraft('Matching', draft.matchingMetric, draft.matchingThreshold, metrics),
    decision:
      draft.decisionMetric === null
        ? null
        : criterionFromDraft('Decision', draft.decisionMetric, draft.decisionThreshold, metrics),
  }
}

function criterionFromDraft(label: string, metricName: string, thresholdText: string, metrics: MetricInfo[]): Criterion {
  const metric = metrics.find((m) => m.name === metricName)
  if (!metric) throw new Error(`${label}: unknown metric "${metricName}".`)
  const threshold = Number(thresholdText)
  if (thresholdText.trim() === '' || !Number.isFinite(threshold)) {
    throw new Error(`${label} threshold must be a number.`)
  }
  return { metric, threshold }
}

function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

// Layers render with the stage's display scale. Export them unscaled at the logical size so the
// PNGs are exactly the mask resolution on every screen (pixelRatio = 1/scale can round to 699 px).
function exportLayersAtLogicalSize(
  stage: Konva.Stage,
  layers: Konva.Layer[],
  size: { width: number; height: number },
): string[] {
  const displayScale = stage.scale()
  stage.scale({ x: 1, y: 1 })
  try {
    return layers.map((layer) =>
      layer.toDataURL({ x: 0, y: 0, width: size.width, height: size.height, pixelRatio: 1 }),
    )
  } finally {
    stage.scale(displayScale)
  }
}

function usePrefersDark(): boolean {
  const query = '(prefers-color-scheme: dark)'
  const [prefersDark, setPrefersDark] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = (event: MediaQueryListEvent) => setPrefersDark(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return prefersDark
}

type ShapeNodeProps = Konva.ShapeConfig &
  KonvaNodeEvents & { kind: ShapeKind; radius: number; ref?: RefCallback<Konva.Shape> }

// Filled primitive shapes, centred on (x, y) and sized by their circumradius.
function ShapeNode({ kind, radius, ...props }: ShapeNodeProps) {
  if (kind === 'circle') return <Circle {...props} radius={radius} />
  if (kind === 'square') return <Rect {...props} width={radius * 2} height={radius * 2} offsetX={radius} offsetY={radius} />
  if (kind === 'triangle') return <RegularPolygon {...props} sides={3} radius={radius} />
  return <Star {...props} numPoints={5} innerRadius={radius * 0.5} outerRadius={radius} />
}
