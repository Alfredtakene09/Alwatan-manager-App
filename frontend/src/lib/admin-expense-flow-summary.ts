import type { AdminExpenseRow } from './admin-dashboard.js'

type ExpenseFlowRow = Pick<AdminExpenseRow, 'flow' | 'status' | 'amountFcfa' | 'purchase'>

export function summarizeAdminExpenseFlows(rows: readonly ExpenseFlowRow[]) {
  const totals = {
    entreeFcfa: 0,
    entreeCount: 0,
    sortieFcfa: 0,
    sortieCount: 0,
    pharmacyInvoiceFcfa: 0,
    pharmacyInvoiceCount: 0,
    normalSortieFcfa: 0,
    normalSortieCount: 0,
  }

  for (const row of rows) {
    if (row.status === 'REJECTED') continue
    if (row.flow === 'ENTREE') {
      totals.entreeFcfa += row.amountFcfa
      totals.entreeCount += 1
      continue
    }

    totals.sortieFcfa += row.amountFcfa
    totals.sortieCount += 1
    if (row.purchase) {
      totals.pharmacyInvoiceFcfa += row.amountFcfa
      totals.pharmacyInvoiceCount += 1
    } else {
      totals.normalSortieFcfa += row.amountFcfa
      totals.normalSortieCount += 1
    }
  }

  return totals
}
