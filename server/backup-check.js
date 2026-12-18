// The check of a backup copy, run in a worker thread by checkCopy in backup.js so that reading
// the whole copy does not hold the server's one thread. It opens only the copy, never the
// live database, and answers with the first three lines of PRAGMA integrity_check ("ok" when
// the copy is whole).

import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

const copy = new DatabaseSync(workerData.file);
try {
  // A copy of a database in WAL mode (the default for local development) says WAL in its
  // header. Make it a rollback-journal file, which is what the restore steps put back.
  copy.exec("PRAGMA journal_mode = DELETE");
  const found = copy.prepare("PRAGMA integrity_check").all().map((row) => row.integrity_check);
  parentPort.postMessage(found.slice(0, 3));
} finally {
  copy.close();
}
