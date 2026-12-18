export type PharmacySaleAmountsSource = {
  grossTotalFcfa: number | null;
  netTotalFcfa: number | null;
  saleLines: Array<{
    lineTotalFcfa: number;
    returns: Array<{ grossRefundFcfa: number; netRefundFcfa: number }>;
  }>;
};

export function pharmacySaleAmounts(sale: PharmacySaleAmountsSource) {
  const lineTotalFcfa = sale.saleLines.reduce((sum, line) => sum + line.lineTotalFcfa, 0);
  const grossTotalFcfa = sale.grossTotalFcfa ?? sale.netTotalFcfa ?? lineTotalFcfa;
  return {
    grossTotalFcfa,
    netTotalFcfa: sale.netTotalFcfa ?? grossTotalFcfa,
    returnedGrossFcfa: sale.saleLines.reduce(
      (sum, line) =>
        sum + line.returns.reduce((lineSum, item) => lineSum + item.grossRefundFcfa, 0),
      0,
    ),
    returnedNetFcfa: sale.saleLines.reduce(
      (sum, line) =>
        sum + line.returns.reduce((lineSum, item) => lineSum + item.netRefundFcfa, 0),
      0,
    ),
  };
}

export function pharmacyPeriodTotals(
  sales: { grossTotalFcfa: number; netTotalFcfa: number },
  returns: { grossRefundFcfa: number; netRefundFcfa: number },
) {
  const grossTotalFcfa = sales.grossTotalFcfa - returns.grossRefundFcfa;
  const netTotalFcfa = sales.netTotalFcfa - returns.netRefundFcfa;
  return {
    grossTotalFcfa,
    netTotalFcfa,
    reductionFcfa: Math.max(0, grossTotalFcfa - netTotalFcfa),
  };
}
