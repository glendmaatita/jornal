// Lightweight SVG charts with keyboard/touch-readable values and data tables.

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { formatCompactRupiah, formatRupiah, formatSignedRupiah } from "@/lib/format"
import { useAnchoredPopover } from "@/lib/use-anchored-popover"

export interface ChartDatum {
  label: string
  value: number
  partial?: boolean
}

interface TooltipDatum {
  label: string
  partial?: boolean
  rows: { label: string; value: number; color: string }[]
  net?: number
}

function ChartTooltip({ datum, anchor, id, onEnter, onLeave }: { datum: TooltipDatum; anchor: HTMLElement; id: string; onEnter: () => void; onLeave: () => void }) {
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor])
  const tooltipRef = useRef<HTMLDivElement>(null)
  const { style } = useAnchoredPopover(true, anchorRef, tooltipRef, { minWidth: 248, matchWidth: false })
  return createPortal(<div ref={tooltipRef} id={id} role="tooltip" style={style} onPointerEnter={onEnter} onPointerLeave={onLeave}
    className="z-[80] overflow-y-auto rounded-[10px] border border-[var(--border)] bg-white p-4 text-[var(--main-dark)] shadow-[0_12px_36px_rgb(27_29_77/0.18)]">
    <p className="text-sm font-bold tracking-tight">{datum.label}</p>
    {datum.partial && <p className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-700"><span className="size-1.5 rounded-full bg-amber-500" />Bulan berjalan · data sementara</p>}
    <dl className="mt-3 space-y-2.5">{datum.rows.map((row) => <div key={row.label} className="flex items-center justify-between gap-3 text-xs"><dt className="flex items-center gap-2 text-muted-foreground"><span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />{row.label}</dt><dd className="font-semibold tabular-nums">{formatRupiah(row.value)}</dd></div>)}</dl>
    {datum.net !== undefined && <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs"><span className="text-muted-foreground">Arus kas bersih</span><strong className={`tabular-nums ${datum.net < 0 ? "text-destructive" : "text-emerald-700"}`}>{formatSignedRupiah(datum.net)}</strong></div>}
  </div>, document.body)
}

/** Full-column hit targets also expose zero months. Month buttons provide the
 * same popup for keyboard users; tapping opens it until an outside tap.
 */
function InteractiveBars({ data, selected, onSelect, height, children }: { data: TooltipDatum[]; selected: number; onSelect: (index: number) => void; height: number; children: ReactNode }) {
  const [popup, setPopup] = useState<{ index: number; anchor: HTMLElement } | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const id = useId()
  const cancelClose = () => { clearTimeout(timer.current) }
  const closeSoon = () => {
    cancelClose()
    timer.current = setTimeout(() => setPopup(null), 140)
  }
  const show = (index: number, anchor: HTMLElement) => {
    cancelClose()
    onSelect(index)
    setPopup({ index, anchor })
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!popup) return
    const close = () => { clearTimeout(timer.current); setPopup(null) }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close() }
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (!wrapperRef.current?.contains(target) && !document.getElementById(id)?.contains(target)) close()
    }
    document.addEventListener("pointerdown", onOutside)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onOutside)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [popup, id])

  return <div ref={wrapperRef}>
    <div className="relative" style={{ height }}>
      {children}
      <div className="absolute inset-0 flex" aria-hidden="true">{data.map((datum, index) => <button key={`${datum.label}-${index}`} type="button" tabIndex={-1} data-chart-trigger={index}
        className={`relative min-w-0 flex-1 rounded-md transition-colors ${popup?.index === index ? "bg-primary/5 ring-1 ring-inset ring-primary/10" : "hover:bg-primary/5"}`}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") show(index, event.currentTarget) }}
        onPointerLeave={(event) => { if (event.pointerType !== "touch") closeSoon() }}
        onClick={(event) => show(index, event.currentTarget)} />)}</div>
    </div>
    <div className="mt-1 flex gap-0.5 text-[11px]">{data.map((datum, index) => (
      <button key={`${datum.label}-${index}`} type="button" onClick={(event) => show(index, event.currentTarget)} onFocus={(event) => show(index, event.currentTarget)} onBlur={closeSoon}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") show(index, event.currentTarget) }} onPointerLeave={(event) => { if (event.pointerType !== "touch") closeSoon() }}
        aria-pressed={selected === index} aria-describedby={popup?.index === index ? id : undefined}
        aria-label={`${datum.label}${datum.partial ? ", bulan berjalan" : ""}: ${datum.rows.map((row) => `${row.label} ${formatRupiah(row.value)}`).join(", ")}`}
        className={`min-w-0 flex-1 rounded px-0.5 py-1 text-center focus-visible:outline-2 focus-visible:outline-primary ${selected === index ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground"}`}>
        {datum.label}{datum.partial ? "*" : ""}
      </button>
    ))}</div>
    {popup && data[popup.index] && <ChartTooltip datum={data[popup.index]} anchor={popup.anchor} id={id} onEnter={cancelClose} onLeave={closeSoon} />}
  </div>
}

function ChartTable({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return <details className="mt-2 text-xs text-muted-foreground">
    <summary className="w-fit cursor-pointer rounded py-1 font-medium text-primary focus-visible:outline-2 focus-visible:outline-primary">Lihat semua angka</summary>
    <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-border/60">
      <table className="w-full text-left tabular-nums">
        <thead className="bg-secondary/50"><tr>{headers.map((header) => <th key={header} scope="col" className="px-2 py-1.5 font-semibold">{header}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index} className="border-t border-border/40">{row.map((value, column) => <td key={column} className="px-2 py-1.5">{value}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </details>
}

export function BarChart({ data, height = 140, color = "var(--primary)", ariaLabel = "Grafik batang", valueLabel = "Nilai" }: { data: ChartDatum[]; height?: number; color?: string; ariaLabel?: string; valueLabel?: string }) {
  const [selected, setSelected] = useState(data.length - 1)
  if (data.length === 0) return null
  const active = Math.max(0, Math.min(selected, data.length - 1))
  const maximum = Math.max(...data.map((datum) => Math.abs(datum.value)), 0)
  if (maximum === 0) return <div role="group" aria-label={ariaLabel}><p className="rounded-[10px] bg-secondary/50 p-4 text-sm text-muted-foreground">Belum ada nilai transaksi tercatat pada rentang grafik ini.</p><ChartTable headers={["Bulan", "Nilai"]} rows={data.map((datum) => [datum.label, formatRupiah(datum.value)])} /></div>
  const max = Math.max(maximum, 1)
  const barWidth = 100 / (data.length * 1.6)

  return (
    <div className="w-full" role="group" aria-label={ariaLabel}>
      <div className="mb-1 text-right text-[11px] text-muted-foreground">Maks. {formatCompactRupiah(maximum)}</div>
      <InteractiveBars data={data.map((datum) => ({ ...datum, rows: [{ label: valueLabel, value: datum.value, color }] }))} height={height} selected={active} onSelect={setSelected}>
      <svg viewBox={`0 0 100 ${height}`} className="w-full" preserveAspectRatio="none" style={{ height }} aria-hidden="true">
        {data.map((datum, index) => {
          const barHeight = Math.max((Math.abs(datum.value) / max) * (height - 8), datum.value === 0 ? 0 : 1)
          const x = index * (100 / data.length) + (100 / data.length - barWidth) / 2
          return (
            <rect
              key={datum.label + index}
              x={x}
              y={height - barHeight}
              width={barWidth}
              height={barHeight}
              rx={1.5}
              fill={color}
              opacity={datum.partial ? 0.45 : 0.9}
            />
          )
        })}
      </svg>
      </InteractiveBars>
      <p className="mt-1 text-xs font-medium tabular-nums" aria-live="polite">{data[active].label}{data[active].partial ? " (berjalan)" : ""}: {formatRupiah(data[active].value)}</p>
      {data.some((datum) => datum.partial) && <p className="mt-1 text-[11px] text-muted-foreground">* Bulan berjalan, data sementara</p>}
      <ChartTable headers={["Bulan", "Nilai"]} rows={data.map((datum) => [datum.label + (datum.partial ? " (berjalan)" : ""), formatRupiah(datum.value)])} />
    </div>
  )
}

export function DualBarChart({ data, height = 140 }: { data: { label: string; in: number; out: number; partial?: boolean }[]; height?: number }) {
  const [selected, setSelected] = useState(data.length - 1)
  if (data.length === 0) return null
  const active = Math.max(0, Math.min(selected, data.length - 1))
  const maximum = Math.max(...data.flatMap((datum) => [datum.in, datum.out]), 0)
  if (maximum === 0) return <div role="group" aria-label="Grafik uang masuk dan keluar per bulan"><p className="rounded-[10px] bg-secondary/50 p-4 text-sm text-muted-foreground">Belum ada uang masuk atau keluar tercatat pada rentang ini.</p><ChartTable headers={["Bulan", "Masuk", "Keluar"]} rows={data.map((datum) => [datum.label, formatRupiah(datum.in), formatRupiah(datum.out)])} /></div>
  const max = Math.max(maximum, 1)
  const groupWidth = 100 / data.length
  const barWidth = groupWidth * 0.3

  return (
    <div className="w-full" role="group" aria-label="Grafik uang masuk dan keluar per bulan">
      <InteractiveBars data={data.map((datum) => ({ ...datum, rows: [{ label: "Masuk", value: datum.in, color: "var(--mint)" }, { label: "Keluar", value: datum.out, color: "var(--primary)" }], net: datum.in - datum.out }))} height={height} selected={active} onSelect={setSelected}>
      <svg viewBox={`0 0 100 ${height}`} className="w-full" preserveAspectRatio="none" style={{ height }} aria-hidden="true">
        {data.map((datum, index) => {
          const groupStart = index * groupWidth
          const inHeight = Math.max((datum.in / max) * (height - 8), datum.in > 0 ? 1 : 0)
          const outHeight = Math.max((datum.out / max) * (height - 8), datum.out > 0 ? 1 : 0)
          return (
            <g key={datum.label + index} opacity={datum.partial ? 0.5 : 0.85}>
              <rect
                x={groupStart + (groupWidth - barWidth * 2 - 1) / 2}
                y={height - inHeight}
                width={barWidth}
                height={inHeight}
                rx={1}
                fill="var(--mint)"
              />
              <rect
                x={groupStart + (groupWidth - barWidth * 2 - 1) / 2 + barWidth + 1}
                y={height - outHeight}
                width={barWidth}
                height={outHeight}
                rx={1}
                fill="var(--primary)"
              />
            </g>
          )
        })}
      </svg>
      </InteractiveBars>
      <p className="mt-1 text-xs font-medium tabular-nums" aria-live="polite">{data[active].label}{data[active].partial ? " (berjalan)" : ""}: Masuk {formatRupiah(data[active].in)} · Keluar {formatRupiah(data[active].out)}</p>
      <div className="mt-0.5 flex items-center gap-3 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="inline-block size-2 rounded-full bg-[var(--mint)]" /> Masuk
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-2 rounded-full bg-primary" /> Keluar
        </span>
        <span className="ml-auto">Maks. {formatCompactRupiah(maximum)}</span>
      </div>
      {data.some((datum) => datum.partial) && <p className="mt-1 text-[11px] text-muted-foreground">* Bulan berjalan, data sementara</p>}
      <ChartTable headers={["Bulan", "Masuk", "Keluar"]} rows={data.map((datum) => [datum.label + (datum.partial ? " (berjalan)" : ""), formatRupiah(datum.in), formatRupiah(datum.out)])} />
    </div>
  )
}

export function LineChart({ data, height = 100 }: { data: ChartDatum[]; height?: number }) {
  if (data.length < 2) return null
  const values = data.map((datum) => datum.value)
  const min = Math.min(...values, 0)
  const max = Math.max(...values, 1)
  const range = max - min || 1
  const points = data.map((datum, index) => {
    const x = (index / (data.length - 1)) * 100
    const y = height - ((datum.value - min) / range) * (height - 6) - 3
    return { x, y }
  })
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ")
  const area = `${path} L100,${height} L0,${height} Z`

  return (
    <div className="w-full" role="group" aria-label="Tren Safe To Spend harian">
      <svg viewBox={`0 0 100 ${height}`} className="w-full" preserveAspectRatio="none" style={{ height }} aria-hidden="true">
        <path d={area} fill="var(--primary)" opacity={0.08} />
        <path d={path} fill="none" stroke="var(--primary)" strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{data[0].label}</span>
        <span>Maks. {formatCompactRupiah(Math.max(...values))}</span>
        <span>{data[data.length - 1].label}</span>
      </div>
      <p className="mt-1 text-xs font-medium tabular-nums">{data[data.length - 1].label}: {formatRupiah(data[data.length - 1].value)}</p>
      <ChartTable headers={["Tanggal", "Safe To Spend"]} rows={data.map((datum) => [datum.label, formatRupiah(datum.value)])} />
    </div>
  )
}
