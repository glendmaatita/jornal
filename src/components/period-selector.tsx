import { DateField } from "@/components/ui/date-field"
import { cn } from "@/lib/utils"
import type { PeriodPreset } from "@/lib/period"

const PRESETS: { value: PeriodPreset; label: string }[] = [
  { value: "today", label: "Hari ini" },
  { value: "week", label: "Minggu ini" },
  { value: "month", label: "Bulan ini" },
  { value: "last_month", label: "Bulan lalu" },
  { value: "year", label: "Tahun ini" },
  { value: "custom", label: "Rentang khusus" },
]

interface PeriodSelectorProps {
  preset: PeriodPreset
  custom: { start: string; end: string }
  onChange: (preset: PeriodPreset) => void
  onCustomChange: (range: { start: string; end: string }) => void
}

export function PeriodSelector({ preset, custom, onChange, onCustomChange }: PeriodSelectorProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2">
        {PRESETS.filter((option) => ["week", "month", "custom"].includes(option.value)).map((option) => <button key={option.value} type="button" aria-pressed={preset === option.value} onClick={() => onChange(option.value)} className={cn("min-h-11 rounded-xl border px-2 py-2 text-sm font-semibold leading-tight", preset === option.value ? "border-primary bg-primary text-white" : "bg-white")}>{option.label}</button>)}
      </div>
      <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground"><span>Periode lain</span><select aria-label="Periode lain" className="min-h-10 rounded-lg border bg-white px-3 text-sm text-foreground" value={["today", "last_month", "year"].includes(preset) ? preset : ""} onChange={(event) => onChange(event.target.value as PeriodPreset)}><option value="" disabled>Pilih periode</option>{PRESETS.filter((option) => ["today", "last_month", "year"].includes(option.value)).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      {preset === "custom" && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <DateField
            value={custom.start}
            onChange={(start) => onCustomChange({ ...custom, start })}
            label="Dari"
          />
          <DateField
            value={custom.end}
            onChange={(end) => onCustomChange({ ...custom, end })}
            label="Sampai"
          />
        </div>
      )}
    </div>
  )
}
