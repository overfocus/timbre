// agent-neuron's engine binary, which runs timbre's network and serves the person's page. There is one route now:
// timbre spawns the built `neuron-engine`. Where it is: $TIMBRE_ENGINE, a directory with the built engine in it
// (rust-engine/target/release/neuron-engine, then the debug one, then a binary of its own); else the sibling
// checkout ../agent-neuron; else a `neuron-engine` on PATH ($AGENT_NEURON still names the checkout, as it did
// before the binary route). The release build is the one users make: `cargo build --release` in agent-neuron's
// rust-engine/.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Where a directory may hold the engine, and what it means if it does.
const CANDIDATES = [
  ['rust-engine/target/release/neuron-engine', 'release'],
  ['rust-engine/target/debug/neuron-engine', 'debug'],
  ['neuron-engine', 'named'],
];

export function findEngine(env = process.env) {
  const tried = [];
  const isFile = (p) => {
    try {
      return existsSync(p) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const at = (dir) => {
    for (const [rel, built] of CANDIDATES) {
      const bin = path.join(dir, rel);
      tried.push(bin);
      if (isFile(bin)) return { bin, built: built === 'named' ? 'TIMBRE_ENGINE' : built };
    }
    return null;
  };
  const onPath = () => {
    for (const d of env.PATH?.split(path.delimiter) ?? []) {
      if (!d) continue;
      const bin = path.join(d, 'neuron-engine');
      tried.push(bin);
      if (isFile(bin)) return { bin, built: 'PATH' };
    }
    return null;
  };

  if (env.TIMBRE_ENGINE) {
    const found = at(path.resolve(env.TIMBRE_ENGINE));
    if (found) return found;
  } else if (env.AGENT_NEURON) {
    const found = at(path.resolve(env.AGENT_NEURON));
    if (found) return found;
  } else {
    const found = at(path.resolve(ROOT, '..', 'agent-neuron')) ?? onPath();
    if (found) return found;
  }
  throw new Error(
    `agent-neuron's engine binary was not found (tried ${tried.join(', ')}). ` +
      'Clone github.com/overfocus/agent-neuron, run `cargo build --release` in its rust-engine/, and set ' +
      'TIMBRE_ENGINE to a folder with the built engine in it (agent-neuron, agent-neuron/rust-engine, or the ' +
      'folder that holds the binary), or put `neuron-engine` on your PATH.',
  );
}
