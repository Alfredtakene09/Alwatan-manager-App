import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  getBackupRoot,
  getProjectRoot,
  getUsbBackupRoot,
  hasPendingForeignBackup,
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

  it("détecte la sauvegarde d'un autre PC non récupérée", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "alwatan-usb-"));
    const usb = path.join(tmp, "usb");
    const local = path.join(tmp, "local");
    try {
      await fs.mkdir(path.join(usb, "manifests"), { recursive: true });
      await fs.mkdir(path.join(local, "manifests"), { recursive: true });
      assert.equal(await hasPendingForeignBackup(usb, local), false);

      const name = "alwatan-20260101-100000.json";
      await fs.writeFile(path.join(usb, "manifests", name), "{}");
      assert.equal(await hasPendingForeignBackup(usb, local), true);

      await fs.writeFile(
        path.join(local, "secours-etat.json"),
        JSON.stringify({ traites: ["alwatan-20260101-100000"] }),
      );
      assert.equal(await hasPendingForeignBackup(usb, local), false);

      await fs.rm(path.join(local, "secours-etat.json"));
      await fs.writeFile(path.join(local, "manifests", name), "{}");
      assert.equal(await hasPendingForeignBackup(usb, local), false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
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
