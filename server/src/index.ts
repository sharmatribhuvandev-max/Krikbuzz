import { createServer } from 'node:http';
import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { SimulationRunner } from './sim/simulator.js';

async function main() {
  const ran = await migrate();
  if (ran.length) console.log(`Applied migrations: ${ran.join(', ')}`);

  const server = createServer(createApp());
  server.listen(config.port, () => {
    console.log(`Krikbuzz API listening on :${config.port}`);
  });

  const simulator = new SimulationRunner();
  if (config.simulatorEnabled) simulator.start();

  const shutdown = async () => {
    await simulator.stop();
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
