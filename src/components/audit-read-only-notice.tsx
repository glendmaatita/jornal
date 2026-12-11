import { Link } from "@tanstack/react-router"

export function AuditReadOnlyNotice() {
  return <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border bg-secondary p-4"><p className="text-sm">Anda sedang melihat laporan audit. Pencatatan dan perubahan data dilakukan di buku aktual. Nonaktifkan pembukuan audit di Pengaturan → Dasar untuk mengubah data.</p><Link to="/settings" className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold text-primary">Buka Pengaturan</Link></div>
}
