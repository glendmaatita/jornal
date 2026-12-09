// Lightweight SVG charts with keyboard/touch-readable values and data tables.

import { useState } from "react"
import { formatCompactRupiah, formatRupiah } from "@/lib/format"

export interface ChartDatum {
  label: string
  value: number
  partial?: boolean
}

function MonthLabels({ data, selected, onSelect }: { data: { label: string; partial?: boolean }[]; selected: number; onSelect: (index: number) => void }) {
  return <div className="mt-1 flex gap-0.5 text-[11px]">{data.map((datum, index) => (
    <button key={`${datum.label}-${index}`} type="button" onClick={() => onSelect(index)} aria-pressed={selected === index}
      className={`min-w-0 flex-1 rounded px-0.5 py-1 text-center focus-visible:outline-2 focus-visible:outline-primary ${selected === index ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground"}`}>
      {datum.label}{datum.partial ? "*" : ""}
    </button>
  ))}</div>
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

export function BarChart({ data, height = 140, color = "var(--primary)", ariaLabel = "Grafik batang" }: { data: ChartDatum[]; height?: number; color?: string; ariaLabel?: string }) {
  const [selected, setSelected] = useState(data.length - 1)
  if (data.length === 0) return null
  const active = Math.max(0, Math.min(selected, data.length - 1))
  const maximum = Math.max(...data.map((datum) => Math.abs(datum.value)), 0)
  const max = Math.max(maximum, 1)
  const barWidth = 100 / (data.length * 1.6)

  return (
    <div className="w-full" role="group" aria-label={ariaLabel}>
      <div className="mb-1 text-right text-[11px] text-muted-foreground">Maks. {formatCompactRupiah(maximum)}</div>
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
      <MonthLabels data={data} selected={active} onSelect={setSelected} />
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
  const max = Math.max(maximum, 1)
  const groupWidth = 100 / data.length
  const barWidth = groupWidth * 0.3

  return (
    <div className="w-full" role="group" aria-label="Grafik uang masuk dan keluar per bulan">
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
                fill="#3eb290"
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
      <MonthLabels data={data} selected={active} onSelect={setSelected} />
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
