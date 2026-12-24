-- Simulation settings live in the database so every API instance agrees on them,
-- whichever instance currently holds the simulator leader lock.
ALTER TABLE matches
  ADD COLUMN sim_running     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN sim_interval_ms INTEGER NOT NULL DEFAULT 2500 CHECK (sim_interval_ms BETWEEN 300 AND 3000);

-- 2.2 s leaves headroom under the 3 s-per-ball requirement after polling and DB latency.
UPDATE matches SET sim_running = true, sim_interval_ms = 2200 WHERE id = 'demo';
