import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hiddenPlatformAdminEmployeeWhereForRegistry,
  isHiddenPlatformAdminEmployee,
} from "./employee.js";

describe("employee registry administrator visibility", () => {
  it("keeps admin-linked employees hidden by default", () => {
    assert.equal(
      isHiddenPlatformAdminEmployee({
        firstName: "Abdoulaye",
        lastName: "Saleh",
        user: { role: "ADMIN" },
      }),
      true,
    );
  });

  it("includes admin employees in the employee registry", () => {
    const employee = {
      firstName: "Abdoulaye",
      lastName: "Saleh",
      jobTitle: "Administrateur",
      user: { role: "ADMIN" },
    };

    assert.equal(isHiddenPlatformAdminEmployee(employee, { includeAdminEmployees: true }), false);

    const conditions = hiddenPlatformAdminEmployeeWhereForRegistry(true).NOT.OR;
    assert.equal(conditions.some((condition) => "user" in condition), false);
    assert.equal(
      conditions.some(
        (condition) =>
          "jobTitle" in condition &&
          condition.jobTitle !== undefined &&
          "equals" in condition.jobTitle,
      ),
      false,
    );
  });

  it("continues hiding superadmin and system-administrator records", () => {
    assert.equal(
      isHiddenPlatformAdminEmployee(
        { firstName: "Root", lastName: "Superadmin", user: { role: "ADMIN" } },
        { includeAdminEmployees: true },
      ),
      true,
    );
    assert.equal(
      isHiddenPlatformAdminEmployee(
        { firstName: "Abdoulaye", lastName: "Saleh", jobTitle: "Administrateur système" },
        { includeAdminEmployees: true },
      ),
      true,
    );
  });
});
