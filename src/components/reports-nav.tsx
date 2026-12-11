import { Link } from "@tanstack/react-router"
import { cn } from "@/lib/utils"

export function ReportsNav({ active }: { active: "overview" | "insights" | "journal" }) {
  return <nav className="mb-5 flex flex-wrap gap-2" aria-label="Jenis laporan">{([{ to: "/reports", label: "Semua laporan", key: "overview" }, { to: "/insights", label: "Insights", key: "insights" }, { to: "/journal", label: "Jurnal Umum", key: "journal" }] as const).map((item) => <Link key={item.key} to={item.to} aria-current={active === item.key ? "page" : undefined} className={cn("rounded-[10px] border px-3 py-2 text-sm font-medium", active === item.key ? "teofin-gradient border-transparent text-white" : "border-transparent bg-white")}>{item.label}</Link>)}</nav>
}
