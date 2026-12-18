import {
  DoctorCompensationType,
  PayrollStatus,
  Prisma,
} from "@prisma/client";
import { prisma } from "./db.js";
import { dedupeEmployeesForSelection } from "./employee.js";
import { effectiveDoctorCategory } from "./doctor-profile.js";

export function currentPayrollPeriod(now = new Date()) {
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

/** « 2026-10 » → { year: 2026, month: 10 } ; null si invalide. */
export function parseYearMonth(value: unknown): { year: number; month: number } | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

/** Paies dont la période (mois de paie) est comprise entre deux mois inclus. */
export function payrollMonthRangeWhere(
  from: { year: number; month: number },
  to: { year: number; month: number },
): Prisma.EmployeePayrollWhereInput {
  const [start, end] =
    from.year * 12 + from.month <= to.year * 12 + to.month ? [from, to] : [to, from];
  return {
    AND: [
      { OR: [{ year: { gt: start.year } }, { year: start.year, month: { gte: start.month } }] },
      { OR: [{ year: { lt: end.year } }, { year: end.year, month: { lte: end.month } }] },
    ],
  };
}

export function payrollPeriodBounds(year: number, month: number) {
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 1);
  return { start, end };
}

export function payrollRowVisibleForPeriod(
  status: PayrollStatus,
  employeeCreatedAt: Date,
  year: number,
  month: number,
) {
  return status === PayrollStatus.PAID || employeeCreatedAt < payrollPeriodBounds(year, month).end;
}

/**
 * Employés dont le salaire compte dans la masse / la paie du mois :
 * fiche active, et compte application actif s’il existe (compte désactivé = hors masse).
 */
export const payrollEligibleEmployeeWhere: Prisma.EmployeeWhereInput = {
  active: true,
  OR: [{ user: { is: null } }, { user: { is: { active: true } } }],
};

/** Filtre sur EmployeePayroll pour n’agréger que les salaires éligibles. */
export const payrollCountedWhere: Prisma.EmployeePayrollWhereInput = {
  employee: payrollEligibleEmployeeWhere,
};

export function employeeGrossSalary(employee: {
  isMedecin: boolean;
  doctorCompensationType: DoctorCompensationType;
  fixedSalaryFcfa: number | null;
}): number | null {
  if (employee.fixedSalaryFcfa != null && employee.fixedSalaryFcfa > 0) {
    return employee.fixedSalaryFcfa;
  }
  if (
    employee.isMedecin &&
    (employee.doctorCompensationType === DoctorCompensationType.FIXED_SALARY ||
      employee.doctorCompensationType === DoctorCompensationType.COMBINED)
  ) {
    return employee.fixedSalaryFcfa ?? 0;
  }
  return null;
}

const payrollEmployeeSelect = {
  id: true,
  firstName: true,
  lastName: true,
  updatedAt: true,
  createdAt: true,
  isMedecin: true,
  doctorCompensationType: true,
  fixedSalaryFcfa: true,
  user: { select: { id: true, active: true } },
} as const;

export function listEligiblePayrollEmployees(
  employees: Prisma.EmployeeGetPayload<{ select: typeof payrollEmployeeSelect }>[],
  registeredBefore?: Date,
) {
  const registeredEmployees = registeredBefore
    ? employees.filter((employee) => employee.createdAt < registeredBefore)
    : employees;

  return dedupeEmployeesForSelection(registeredEmployees)
    .filter((employee) => !employee.user || employee.user.active)
    .map((employee) => ({
      employeeId: employee.id,
      grossFcfa: employeeGrossSalary(employee),
    }))
    .filter((row): row is { employeeId: string; grossFcfa: number } =>
      row.grossFcfa != null && row.grossFcfa > 0,
    );
}

export async function ensurePayrollForMonth(year: number, month: number) {
  const employees = await prisma.employee.findMany({
    where: payrollEligibleEmployeeWhere,
    select: payrollEmployeeSelect,
  });

  const { end } = payrollPeriodBounds(year, month);
  const eligible = listEligiblePayrollEmployees(employees, end);

  if (!eligible.length) return { created: 0, total: 0, eligibleIds: new Set<string>() };

  const isLate = Date.now() >= end.getTime();

  await prisma.$transaction(
    eligible.map((row) =>
      prisma.employeePayroll.upsert({
        where: {
          employeeId_year_month: {
            employeeId: row.employeeId,
            year,
            month,
          },
        },
        create: {
          employeeId: row.employeeId,
          year,
          month,
          grossFcfa: row.grossFcfa,
          status: isLate ? PayrollStatus.LATE : PayrollStatus.PENDING,
        },
        update: {},
      }),
    ),
  );

  // Fiche non payée : suit le salaire actuel de la fiche employé (la paie versée reste figée).
  await prisma.$transaction(
    eligible.map((row) =>
      prisma.employeePayroll.updateMany({
        where: {
          employeeId: row.employeeId,
          year,
          month,
          status: { not: PayrollStatus.PAID },
          grossFcfa: { not: row.grossFcfa },
        },
        data: { grossFcfa: row.grossFcfa },
      }),
    ),
  );

  return {
    created: eligible.length,
    total: eligible.length,
    eligibleIds: new Set(eligible.map((row) => row.employeeId)),
  };
}

export async function countEligiblePayrollEmployees() {
  const employees = await prisma.employee.findMany({
    where: payrollEligibleEmployeeWhere,
    select: payrollEmployeeSelect,
  });
  return listEligiblePayrollEmployees(employees).length;
}

/** Masse salariale courante : salaires à jour des fiches, hors période et hors paie figée. */
export async function sumCurrentFichePayrollMass() {
  const employees = await prisma.employee.findMany({
    where: payrollEligibleEmployeeWhere,
    select: payrollEmployeeSelect,
  });
  return listEligiblePayrollEmployees(employees).reduce((sum, row) => sum + row.grossFcfa, 0);
}

export async function getPayrollPeriodSummaries() {
  const rows = await prisma.employeePayroll.findMany({
    where: payrollCountedWhere,
    select: {
      year: true,
      month: true,
      status: true,
      employee: { select: { createdAt: true } },
    },
  });

  const byPeriod = new Map<
    string,
    { year: number; month: number; total: number; paid: number; unpaid: number }
  >();

  for (const row of rows) {
    if (!payrollRowVisibleForPeriod(row.status, row.employee.createdAt, row.year, row.month)) {
      continue;
    }
    const key = `${row.year}-${row.month}`;
    const entry = byPeriod.get(key) ?? {
      year: row.year,
      month: row.month,
      total: 0,
      paid: 0,
      unpaid: 0,
    };
    entry.total += 1;
    if (row.status === PayrollStatus.PAID) {
      entry.paid += 1;
    } else {
      entry.unpaid += 1;
    }
    byPeriod.set(key, entry);
  }

  return [...byPeriod.values()].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.month - a.month,
  );
}

export async function fetchPayrollRowsForMonth(year: number, month: number) {
  const employees = await prisma.employee.findMany({
    where: payrollEligibleEmployeeWhere,
    select: payrollEmployeeSelect,
  });
  const { end } = payrollPeriodBounds(year, month);
  const eligibleIds = new Set(
    listEligiblePayrollEmployees(employees, end).map((row) => row.employeeId),
  );
  const rows = await prisma.employeePayroll.findMany({
    where: { year, month, ...payrollCountedWhere },
    include: employeePayrollInclude,
    orderBy: [{ status: "asc" }, { employee: { lastName: "asc" } }],
  });
  return rows.filter(
    (row) => row.status === PayrollStatus.PAID || eligibleIds.has(row.employeeId),
  );
}

export function mapEmployeeService(employee: {
  isMedecin: boolean;
  jobTitle: string | null;
  user: { role: string } | null;
}): string {
  const role = employee.user?.role ?? "";
  const title = (employee.jobTitle ?? "").toLowerCase();
  if (employee.isMedecin || role === "MEDECIN") return "Médecins";
  if (role === "LABORANTIN" || title.includes("labo")) return "Labo";
  if (role === "RECEPTIONNISTE" || title.includes("réception") || title.includes("reception")) {
    return "Réception";
  }
  if (role === "ADMIN" || title.includes("admin")) return "Admin";
  if (role === "SOIGNANT" || title.includes("infirm")) return "Infirmiers";
  return "Autres";
}

export const employeePayrollInclude = {
  employee: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      jobTitle: true,
      isMedecin: true,
      doctorCategory: true,
      specialty: true,
      fixedSalaryFcfa: true,
      bonusFcfa: true,
      user: { select: { role: true, active: true } },
    },
  },
} satisfies Prisma.EmployeePayrollInclude;

export function serializePayrollRow(
  row: Prisma.EmployeePayrollGetPayload<{
    include: typeof employeePayrollInclude;
  }>,
  options?: { pendingAdvancesFcfa?: number; pendingOvertimeFcfa?: number },
) {
  const employee = row.employee;
  const advances =
    row.status === "PAID"
      ? row.advanceDeductionFcfa
      : (options?.pendingAdvancesFcfa ?? 0);
  const primeFcfa =
    row.status === "PAID"
      ? row.primeFcfa
      : (options?.pendingOvertimeFcfa ?? row.primeFcfa ?? 0);
  const netBeforeAdvances = row.grossFcfa + primeFcfa;
  return {
    id: row.id,
    year: row.year,
    month: row.month,
    grossFcfa: row.grossFcfa,
    primeFcfa,
    pendingAdvancesFcfa: advances,
    advanceDeductionFcfa: row.advanceDeductionFcfa,
    netFcfa: Math.max(0, netBeforeAdvances - advances),
    netBeforeAdvancesFcfa: netBeforeAdvances,
    status: row.status,
    paymentMethod: row.paymentMethod,
    remarks: row.remarks,
    paidAt: row.paidAt?.toISOString() ?? null,
    employee: {
      id: employee.id,
      fullName: `${employee.firstName} ${employee.lastName}`.trim(),
      jobTitle: employee.jobTitle,
      service: mapEmployeeService(employee),
      isMedecin: employee.isMedecin,
      doctorCategory: effectiveDoctorCategory(employee),
    },
  };
}
