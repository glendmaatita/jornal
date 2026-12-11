import { SelectField } from "@/components/ui/select-field"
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
        {PRESETS.filter((option) => ["week", "month", "custom"].includes(option.value)).map((option) => <button key={option.value} type="button" aria-pressed={preset === option.value} onClick={() => onChange(option.value)} className={cn("min-h-11 rounded-[10px] border px-2 py-2 text-sm font-semibold leading-tight", preset === option.value ? "teofin-gradient border-transparent text-white" : "border-transparent bg-white")}>{option.label}</button>)}
      </div>
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>Periode lain</span>
        <SelectField aria-label="Periode lain" size="compact" placeholder="Pilih periode"
          value={["today", "last_month", "year"].includes(preset) ? preset : ""}
          onChange={(value) => { if (value) onChange(value as PeriodPreset) }}
          options={PRESETS.filter((option) => ["today", "last_month", "year"].includes(option.value))} />
      </div>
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
