// agent-neuron's reference engine, which runs timbre's network and serves the page. It is not on npm yet, so it is
// found at $TIMBRE_ENGINE (or $AGENT_NEURON), else as an installed `agent-neuron` package, else in a checkout beside
// timbre's own folder. Its dist/ must be built (`npm run build` in agent-neuron).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function findEngine(env = process.env) {
  const tried = [];
  const at = (dir) => {
    const entry = path.join(dir, 'dist', 'engine', 'index.js');
    tried.push(entry);
    return existsSync(entry) ? { dir, entry, page: path.join(dir, 'dist', 'engine', 'page.js') } : null;
  };
  const named = env.TIMBRE_ENGINE ?? env.AGENT_NEURON;
  if (named) {
    const e = at(path.resolve(named));
    if (e) return e;
  } else {
    try {
      const entry = fileURLToPath(import.meta.resolve('agent-neuron/engine'));
      const e = at(path.resolve(path.dirname(entry), '..', '..'));
      if (e) return e;
    } catch {
      /* not installed */
    }
    const e = at(path.resolve(ROOT, '..', 'agent-neuron'));
    if (e) return e;
  }
  throw new Error(`agent-neuron's engine was not found (tried ${tried.join(', ')}). Clone github.com/overfocus/agent-neuron, run npm install and npm run build there, and set TIMBRE_ENGINE to its folder.`);
}
