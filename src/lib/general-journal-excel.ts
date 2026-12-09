import type { GeneralJournal } from "./general-journal"

export interface JournalExport {
  journal: GeneralJournal
  companyName: string
  auditMode: boolean
  start: string
  end: string
}

/** Loaded only when exporting; all amounts remain native numeric Excel cells. */
export async function generalJournalExcel({ journal, companyName, auditMode, start, end }: JournalExport): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import("exceljs")
  const workbook = new ExcelJS.Workbook()
  workbook.creator = "Jornal"
  workbook.calcProperties.fullCalcOnLoad = true
  const sheet = workbook.addWorksheet("Jurnal Umum", { views: [{ state: "frozen", ySplit: 6 }], pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } })
  sheet.columns = [{ width: 16 }, { width: 38 }, { width: 40 }, { width: 32 }, { width: 20 }, { width: 20 }, { width: 22 }]
  for (let row = 1; row <= 4; row++) sheet.mergeCells(row, 1, row, 7)
  sheet.getCell("A1").value = "JURNAL UMUM"
  sheet.getCell("A1").font = { name: "Calibri", size: 18, bold: true, color: { argb: "FF1B1D4D" } }
  sheet.getRow(1).height = 30
  sheet.getCell("A2").value = `${companyName} · Pembukuan ${auditMode ? "audit" : "aktual"}`
  sheet.getCell("A3").value = `Periode ${start} s.d. ${end} · Mata uang IDR`
  sheet.getCell("A4").value = "Dibentuk otomatis dari klasifikasi transaksi kas; tanpa jurnal penyesuaian dan tanpa memposting ulang saldo awal."
  sheet.getCell("A4").alignment = { wrapText: true, vertical: "middle" }
  sheet.getRow(4).height = 30
  const header = sheet.getRow(6)
  header.values = ["Tanggal", "Referensi transaksi", "Keterangan", "Akun", "Debit (Rp)", "Kredit (Rp)", "Status"]
  const styleHeader = (row: typeof header) => {
    row.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } }
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1B1D4D" } }
    row.height = 24
  }
  styleHeader(header)
  const count = journal.entries.reduce((total, entry) => total + entry.lines.length, 0)
  if (count > 1_048_569) throw new Error("Terlalu banyak baris untuk Excel. Persempit rentang tanggal.")
  let rowNumber = 7
  journal.entries.forEach((entry, index) => {
    for (const line of entry.lines) {
      const row = sheet.getRow(rowNumber++)
      row.values = [new Date(`${entry.date}T00:00:00Z`), entry.id, entry.description, line.account, line.debit, line.credit, entry.needsReview ? "Perlu ditinjau" : "Terklasifikasi"]
      row.font = { name: "Calibri", size: 11 }
      row.alignment = { vertical: "top", wrapText: true }
      row.height = Math.max(30, Math.ceil(Math.max(entry.description.length / 38, line.account.length / 30)) * 15)
      row.getCell(1).numFmt = "dd mmm yyyy"
      if (index % 2 === 1) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } }
    }
  })
  for (const column of [5, 6]) sheet.getColumn(column).numFmt = '#,##0;[Red](#,##0);"-"'
  const total = sheet.getRow(rowNumber)
  total.getCell(4).value = "TOTAL"
  total.getCell(5).value = count ? { formula: `SUM(E7:E${rowNumber - 1})`, result: journal.totalDebit } : 0
  total.getCell(6).value = count ? { formula: `SUM(F7:F${rowNumber - 1})`, result: journal.totalCredit } : 0
  styleHeader(total)
  sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: Math.max(6, rowNumber - 1), column: 7 } }
  sheet.pageSetup.printTitlesRow = "1:6"
  return new Uint8Array(await workbook.xlsx.writeBuffer()).buffer
}
