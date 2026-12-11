import { useEffect, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Archive, ArrowRight, Building2, Check, Pencil, Plus, RotateCcw, Search } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useAppDialog } from "@/components/ui/app-dialog-context"
import { Card, CardContent } from "@/components/ui/card"
import { TextField } from "@/components/ui/text-field"
import { activeCompany, loadCachedCompanies, loadCompanies, multiCompanyCreationEnabled, pendingChangesForCompany, persistCompanyDrafts, rememberCompanyCreationReturn, selectCompany, subscribeCompanies, updateCompany } from "@/lib/companies"
import type { Company } from "@/lib/types"
import { CompanyLogo, CompanyLogoEditor } from "@/components/company-logo"

export function CompaniesPage() {
  const dialog = useAppDialog()
  const queryClient = useQueryClient()
  const cachedCompanies = loadCachedCompanies()
  const { data: companies = [], isLoading, error } = useQuery({
    queryKey: ["jornal", "companies"],
    queryFn: loadCompanies,
    initialData: cachedCompanies.length > 0 ? cachedCompanies : undefined,
  })
  const current = activeCompany()
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [message, setMessage] = useState("")
  const [pending, setPending] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [pendingCounts, setPendingCounts] = useState<Record<string, number>>({})
  const accessEnded = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("access") === "ended"

  useEffect(() => subscribeCompanies(() => {
    queryClient.setQueryData(["jornal", "companies"], loadCachedCompanies())
  }), [queryClient])

  useEffect(() => {
    let cancelled = false
    void Promise.all(companies.map(async (company) => [company.id, await pendingChangesForCompany(company)] as const)).then((entries) => {
      if (!cancelled) setPendingCounts(Object.fromEntries(entries))
    })
    return () => { cancelled = true }
  }, [companies])

  const visibleCompanies = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("id")
    return needle ? companies.filter((company) => company.name.toLocaleLowerCase("id").includes(needle)) : companies
  }, [companies, search])

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["jornal", "companies"] })
  }

  const switchCompany = (company: Company) => {
    const source = activeCompany()
    void (source ? persistCompanyDrafts(source) : Promise.resolve()).then(() => {
      selectCompany(company.id)
      const detailPath = /^\/transactions\/[^/]+(?:\/edit)?$/.test(window.location.pathname)
      const path = detailPath ? "/transactions" : window.location.pathname === "/companies" ? "/" : window.location.pathname
      const search = new URLSearchParams(window.location.search)
      search.set("company", company.id)
      window.location.assign(`${path}?${search.toString()}`)
    }).catch(() => void dialog.alert({
      title: "Company belum dapat dibuka",
      description: "Draft belum tersimpan dengan aman. Coba lagi setelah sinkronisasi selesai.",
      tone: "destructive",
    }))
  }

  const saveName = async (company: Company) => {
    if (!name.trim()) return
    setPending(company.id)
    setMessage("")
    try {
      await updateCompany(company, { name })
      setEditing(null)
      await refresh()
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Nama company gagal disimpan")
    } finally { setPending(null) }
  }

  const changeStatus = async (company: Company) => {
    setPending(company.id)
    setMessage("")
    try {
      if (company.status === "ACTIVE") {
        const count = await pendingChangesForCompany(company)
        if (count > 0) throw new Error(`Selesaikan ${count} perubahan tertunda sebelum mengarsipkan company.`)
        const confirmation = await dialog.prompt({
          title: `Arsipkan ${company.name}?`,
          description: "Company menjadi hanya-baca dan tidak dapat dipakai untuk membuat transaksi baru sampai dipulihkan.",
          inputLabel: "Nama company",
          requiredValue: company.name,
          confirmLabel: "Arsipkan company",
          tone: "destructive",
        })
        if (confirmation === null) return
      }
      await updateCompany(company, { status: company.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE" })
      await refresh()
      if (company.id === current?.id && company.status === "ACTIVE") {
        const replacement = companies.find((item) => item.id !== company.id && item.status === "ACTIVE")
        if (replacement) switchCompany(replacement)
        else window.location.assign(`/companies?company=${encodeURIComponent(company.id)}`)
      }
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Status company gagal diubah")
    } finally { setPending(null) }
  }

  if (isLoading) return <p className="py-10 text-center text-sm text-muted-foreground">Memuat company…</p>

  return (
    <div className="space-y-4 pb-8">
      <div className="flex items-center justify-between gap-3">
        <div><h1 className="flex items-center gap-2 text-2xl tracking-tight"><Building2 className="size-5 text-primary" aria-hidden="true" />Company</h1><p className="mt-1 text-sm text-muted-foreground">Setiap company memiliki pembukuan terpisah.</p></div>
        {multiCompanyCreationEnabled && <Link to="/companies/new" onClick={() => rememberCompanyCreationReturn()} className="inline-flex h-10 items-center gap-2 rounded-[10px] teofin-gradient px-4 text-sm font-semibold text-white shadow-[0_6px_18px_rgb(22_87_157/0.22)]"><Plus className="size-4" />Tambah</Link>}
      </div>
      {accessEnded && <p className="rounded-[10px] bg-amber-50 p-3 text-sm text-amber-800" role="status">Akses ke company sebelumnya sudah berakhir. Pilih company lain atau buat company baru.</p>}
      {(message || error) && <p className="rounded-[10px] bg-red-50 p-3 text-sm text-red-700" role="alert">{message || String(error)}</p>}
      {companies.length > 5 && <TextField value={search} onChange={setSearch} label="Cari company" icon={Search} />}
      <div className="space-y-3">
        {visibleCompanies.map((company) => (
          <Card key={company.id} className={company.id === current?.id ? "border-[var(--link)]/50" : ""}>
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3"><CompanyLogo company={company} /><div className="min-w-0"><p className="truncate font-semibold">{company.name}</p><p className="text-xs text-muted-foreground">{company.status === "ARCHIVED" ? "Diarsipkan" : company.id === current?.id ? "Company aktif" : "Aktif"}{pendingCounts[company.id] ? ` · ${pendingCounts[company.id]} perubahan tertunda` : ""}</p></div></div>
                {company.id === current?.id && <Check className="size-5 text-[var(--link)]" aria-label="Company aktif" />}
              </div>
              {editing === company.id ? <div className="mt-4 flex gap-2"><div className="flex-1"><TextField value={name} onChange={setName} label="Nama company" icon={Building2} /></div><Button className="mt-6" size="sm" onClick={() => void saveName(company)} disabled={pending === company.id}><Check aria-hidden="true" />Simpan</Button></div> : null}
              <div className="mt-4 flex flex-wrap gap-2 border-t border-border/60 pt-3">
                {company.status === "ACTIVE" && company.id !== current?.id && <Button size="sm" variant="outline" onClick={() => switchCompany(company)}><ArrowRight aria-hidden="true" />Buka company</Button>}
                <Button size="sm" variant="ghost" onClick={() => { setEditing(company.id); setName(company.name) }}><Pencil aria-hidden="true" />Ubah nama</Button>
                <Button size="sm" variant="ghost" onClick={() => void changeStatus(company)} disabled={pending === company.id}>{company.status === "ACTIVE" ? <><Archive />Arsipkan</> : <><RotateCcw />Pulihkan</>}</Button>
              </div>
              {company.id === current?.id && <div className="mt-3"><CompanyLogoEditor company={company} /></div>}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}
