/** Test fixture: a stand-in server process that supervises one real worker and prints its pid. */
import { openEngineDb } from '../../src/db';
import { createSupervisor } from '../../src/supervisor';

const db = openEngineDb();
const sup = createSupervisor({ db, stdio: 'ignore', log: () => {} });
const pid = sup.start();
process.stdout.write(JSON.stringify({ parentPid: process.pid, workerPid: pid }) + '\n');
setInterval(() => {}, 1000);
