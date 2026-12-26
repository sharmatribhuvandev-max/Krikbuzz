import { createServer } from 'node:http';
import { CommentaryWorker } from './ai/commentary.js';
import { getLlm } from './ai/llm.js';
import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { matchEvents } from './events.js';
import { startFanout } from './realtime/fanout.js';
import { Hub } from './realtime/hub.js';
import { WicketNotifier } from './push/push.js';
import { SimulationRunner } from './sim/simulator.js';

async function main() {
  const ran = await migrate();
  if (ran.length) console.log(`Applied migrations: ${ran.join(', ')}`);

  const server = createServer(createApp());
  const hub = new Hub().attach(server, '/ws');
  const fanout = await startFanout({ hub, events: matchEvents, redisUrl: config.redisUrl });
  console.log(`Fan-out mode: ${fanout.mode}`);

  server.listen(config.port, () => {
    console.log(`Krikbuzz API listening on :${config.port} (WebSocket at /ws)`);
  });

  // Commentary for balls bowled on this instance, generated off the live path.
  const commentary = new CommentaryWorker(matchEvents).start();
  console.log(`LLM: ${getLlm()?.name ?? 'none (template commentary, rule-based answers)'}`);

  // Web push for wickets (bonus), also off the live path.
  const wickets = new WicketNotifier(matchEvents).start();

  const simulator = new SimulationRunner();
  if (config.simulatorEnabled) simulator.start();

  const shutdown = async () => {
    await simulator.stop();
    commentary.stop();
    wickets.stop();
    hub.close();
    await fanout.close();
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
