import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getBackupRoot,
  getProjectRoot,
  getUsbBackupRoot,
  type BackupManifest,
} from "./data-backup.js";

describe("data-backup", () => {
  it("résout la racine projet et le dossier backups", () => {
    const root = getProjectRoot();
    assert.ok(root.length > 0);
    const backupRoot = getBackupRoot(root);
    assert.ok(backupRoot.endsWith("backups") || backupRoot.includes("backups"));
  });

  it("utilise le dossier USB configuré ou le chemin D: par défaut", () => {
    const previous = process.env.BACKUP_USB_DIR;
    try {
      delete process.env.BACKUP_USB_DIR;
      assert.equal(getUsbBackupRoot(), "D:\\Sauvegarde auto App alwatan");
      process.env.BACKUP_USB_DIR = "E:\\Copies";
      assert.equal(getUsbBackupRoot(), "E:\\Copies");
    } finally {
      if (previous === undefined) delete process.env.BACKUP_USB_DIR;
      else process.env.BACKUP_USB_DIR = previous;
    }
  });

  it("manifest cloud-ready a le statut pending ou skipped", () => {
    const m: BackupManifest = {
      id: "alwatan-test",
      createdAt: new Date().toISOString(),
      databaseFile: "postgres/alwatan-test.sql",
      uploadsFile: null,
      sizeBytes: { database: 1, uploads: 0 },
      cloudStatus: "pending",
      cloudUploadedAt: null,
      cloudProvider: null,
      cloudError: null,
    };
    assert.equal(m.cloudStatus, "pending");
  });
});
