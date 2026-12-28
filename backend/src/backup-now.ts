import "dotenv/config";
import { runDataBackup } from "./lib/data-backup.js";

/** Sauvegarde immédiate ; code 0 seulement si la clé USB est vraiment à jour (bascule entre PC). */
const result = await runDataBackup();
if (!result.ok || result.usb !== "ok") {
  console.error(`[backup] clé USB non à jour (${result.error ?? result.usb ?? "erreur"})`);
  process.exit(1);
}
process.exit(0);
