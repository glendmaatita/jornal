import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Archive, Plus, RotateCcw, Search, Users, UsersRound } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { TextField } from "@/components/ui/text-field"
import { formatRupiah } from "@/lib/format"
import { listCustomers, setCustomerArchived } from "@/lib/invoice-client"

export function CustomersPage() {
  const client = useQueryClient(); const [search, setSearch] = useState(""); const [archived, setArchived] = useState(false)
  const [page, setPage] = useState(1)
  const perPage = 25
  const query = useQuery({ queryKey: ["invoice", "customers", search, archived, page], queryFn: () => listCustomers({ search, page, perPage, status: archived ? "ARCHIVED" : "ACTIVE" }) })
  const refresh = () => client.invalidateQueries({ queryKey: ["invoice"] })
  return <div className="space-y-4 pb-8"><header className="flex items-center justify-between"><div><h1 className="flex items-center gap-2 text-2xl tracking-tight"><Users className="size-5 text-primary" aria-hidden="true" />Pelanggan</h1><p className="text-sm text-muted-foreground">Kontak dan riwayat invoice per company.</p></div><Link to="/customers/new" className="inline-flex h-10 items-center gap-2 rounded-[10px] teofin-gradient px-4 text-sm font-semibold text-white shadow-[0_6px_18px_rgb(22_87_157/0.22)]"><Plus className="size-4" />Tambah</Link></header>
    <div className="flex gap-2"><div className="flex-1"><TextField label="Cari nama, email, telepon, kota" icon={Search} value={search} onChange={(value) => { setSearch(value); setPage(1) }} /></div><Button className="mt-6" variant="outline" onClick={() => { setArchived((value) => !value); setPage(1) }}>{archived ? <RotateCcw aria-hidden="true" /> : <Archive aria-hidden="true" />}{archived ? "Aktif" : "Arsip"}</Button></div>
    {query.isLoading && <p className="py-8 text-center text-sm">Memuat pelanggan…</p>}{query.error && <div role="alert" className="rounded-[10px] bg-red-50 p-3 text-sm text-red-700"><p>Pelanggan belum dapat dimuat. Silakan coba lagi.</p><Button variant="ghost" size="sm" onClick={() => void query.refetch()}>Coba lagi</Button></div>}
    <div className="space-y-3">{query.data?.items.map((customer) => <Card key={customer.id}><CardContent className="p-4"><Link to="/customers/$customerId" params={{ customerId: customer.id }} className="block"><div className="flex justify-between gap-3"><div className="flex min-w-0 items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-[var(--soft-blue)] text-[var(--brand-blue)]"><UsersRound className="size-4" aria-hidden="true" /></span><div className="min-w-0"><p className="truncate font-semibold">{customer.name}</p>{customer.email && <p className="truncate text-xs text-muted-foreground">{customer.email}</p>}{[customer.phone, customer.city].some(Boolean) ? <p className="truncate text-xs text-muted-foreground">{[customer.phone, customer.city].filter(Boolean).join(" · ")}</p> : !customer.email && <p className="text-xs text-muted-foreground">Kontak belum lengkap</p>}</div></div><div className="shrink-0 text-right"><p className="font-semibold tabular-nums">{formatRupiah(customer.unpaidTotal)}</p><p className="text-xs text-muted-foreground">{customer.activeInvoiceCount} belum dibayar</p></div></div></Link><Button className="mt-3" size="sm" variant="ghost" onClick={() => void setCustomerArchived(customer, !archived).then(async () => { if (query.data?.items.length === 1 && page > 1) setPage((value) => value - 1); await refresh() })}>{archived ? <RotateCcw /> : <Archive />}{archived ? "Pulihkan" : "Arsipkan"}</Button></CardContent></Card>)}</div>
    {query.isSuccess && !query.data.items.length && <Card><CardContent className="p-8 text-center"><Search className="mx-auto mb-2 size-7 text-muted-foreground" /><p>{search.trim() ? "Tidak ada pelanggan yang cocok dengan pencarian." : "Belum ada pelanggan."}</p></CardContent></Card>}
    {query.data && (query.data.totalItems > 0 || page > 1) && <nav aria-label="Pagination pelanggan" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground" aria-live="polite">{query.data.items.length ? `${(page - 1) * perPage + 1}–${(page - 1) * perPage + query.data.items.length}` : "0"} dari {query.data.totalItems} pelanggan</p>
      <div className="flex items-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1 || query.isFetching} onClick={() => setPage((value) => value - 1)}>Sebelumnya</Button><span className="text-sm tabular-nums">{page} / {query.data.totalPages}</span><Button variant="outline" size="sm" disabled={page >= query.data.totalPages || query.isFetching} onClick={() => setPage((value) => value + 1)}>Berikutnya</Button></div>
    </nav>}
  </div>
}
