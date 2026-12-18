import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DoctorCompensationType, PayrollStatus } from "@prisma/client";
import {
  listEligiblePayrollEmployees,
  parseYearMonth,
  payrollEligibleEmployeeWhere,
  payrollMonthRangeWhere,
  payrollRowVisibleForPeriod,
} from "./admin-payroll.js";

describe("listEligiblePayrollEmployees", () => {
  it("exclut un employé dont le compte application est désactivé", () => {
    const rows = listEligiblePayrollEmployees([
      {
        id: "e1",
        firstName: "Actif",
        lastName: "User",
        updatedAt: new Date(),
        createdAt: new Date(),
        isMedecin: false,
        doctorCompensationType: DoctorCompensationType.FIXED_SALARY,
        fixedSalaryFcfa: 100_000,
        user: { id: "u1", active: true },
      },
      {
        id: "e2",
        firstName: "Inactif",
        lastName: "Compte",
        updatedAt: new Date(),
        createdAt: new Date(),
        isMedecin: false,
        doctorCompensationType: DoctorCompensationType.FIXED_SALARY,
        fixedSalaryFcfa: 200_000,
        user: { id: "u2", active: false },
      },
      {
        id: "e3",
        firstName: "Sans",
        lastName: "Compte",
        updatedAt: new Date(),
        createdAt: new Date(),
        isMedecin: false,
        doctorCompensationType: DoctorCompensationType.FIXED_SALARY,
        fixedSalaryFcfa: 150_000,
        user: null,
      },
    ]);

    assert.deepEqual(
      rows.map((r) => r.employeeId).sort(),
      ["e1", "e3"],
    );
    assert.equal(
      rows.reduce((sum, r) => sum + r.grossFcfa, 0),
      250_000,
    );
  });

  it("ne compte que les salaires fixes positifs des fiches éligibles", () => {
    const employee = {
      updatedAt: new Date(),
      createdAt: new Date(),
      isMedecin: false,
      doctorCompensationType: DoctorCompensationType.FIXED_SALARY,
      user: null,
    };
    const rows = listEligiblePayrollEmployees([
      { ...employee, id: "1", firstName: "Salaire", lastName: "Actif", fixedSalaryFcfa: 120_000 },
      { ...employee, id: "2", firstName: "Sans", lastName: "Salaire", fixedSalaryFcfa: null },
      { ...employee, id: "3", firstName: "Salaire", lastName: "Zero", fixedSalaryFcfa: 0 },
      { ...employee, id: "4", firstName: "Compte", lastName: "Desactive", fixedSalaryFcfa: 90_000, user: { id: "u4", active: false } },
    ]);

    assert.deepEqual(rows, [{ employeeId: "1", grossFcfa: 120_000 }]);
    assert.deepEqual(payrollEligibleEmployeeWhere, {
      active: true,
      OR: [{ user: { is: null } }, { user: { is: { active: true } } }],
    });
  });

  it("n'inclut un employé qu'à partir du mois de son inscription", () => {
    const employee = {
      firstName: "Nouvel",
      lastName: "Employe",
      updatedAt: new Date(),
      createdAt: new Date(2026, 10, 18),
      isMedecin: false,
      doctorCompensationType: DoctorCompensationType.FIXED_SALARY,
      fixedSalaryFcfa: 200_000,
      user: null,
    };
    const octoberEnd = new Date(2026, 10, 1);
    const novemberEnd = new Date(2026, 11, 1);

    assert.deepEqual(listEligiblePayrollEmployees([{ ...employee, id: "new" }], octoberEnd), []);
    assert.deepEqual(listEligiblePayrollEmployees([{ ...employee, id: "new" }], novemberEnd), [
      { employeeId: "new", grossFcfa: 200_000 },
    ]);
  });
});

describe("historique par mois de paie", () => {
  it("lit un mois « AAAA-MM » et refuse le reste", () => {
    assert.deepEqual(parseYearMonth("2026-09"), { year: 2026, month: 9 });
    assert.equal(parseYearMonth("2026-13"), null);
    assert.equal(parseYearMonth("2026-09-01"), null);
    assert.equal(parseYearMonth(undefined), null);
  });

  it("filtre les périodes entre deux mois inclus, même à cheval sur deux années", () => {
    assert.deepEqual(payrollMonthRangeWhere({ year: 2026, month: 11 }, { year: 2027, month: 2 }), {
      AND: [
        { OR: [{ year: { gt: 2026 } }, { year: 2026, month: { gte: 11 } }] },
        { OR: [{ year: { lt: 2027 } }, { year: 2027, month: { lte: 2 } }] },
      ],
    });
  });

  it("remet les mois dans l'ordre s'ils sont inversés", () => {
    assert.deepEqual(
      payrollMonthRangeWhere({ year: 2026, month: 10 }, { year: 2026, month: 8 }),
      payrollMonthRangeWhere({ year: 2026, month: 8 }, { year: 2026, month: 10 }),
    );
  });

  it("masque les paies non payées avant l'inscription, sans masquer les paies déjà payées", () => {
    const createdAt = new Date(2026, 10, 18);

    assert.equal(payrollRowVisibleForPeriod(PayrollStatus.PENDING, createdAt, 2026, 10), false);
    assert.equal(payrollRowVisibleForPeriod(PayrollStatus.PENDING, createdAt, 2026, 11), true);
    assert.equal(payrollRowVisibleForPeriod(PayrollStatus.PAID, createdAt, 2026, 10), true);
  });
});
