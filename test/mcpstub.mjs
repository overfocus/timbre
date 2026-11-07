// A stand-in MCP model server, for tests: MCP over stdio, one tool ("answer",
// or "x" in the other-tool mode), which answers from the call's arguments the
// way test/stub-model.mjs answers from its folder — so the end-to-end run
// test can go through MCP with the same shapes.
//   ok           the step's object as the tool's text answer
//   structured   the answer as structuredContent, {json, cost_usd: 0.01}
//   envelope     the answer as text with {json, cost_usd: 0.01}
//   plain-cost   the answer's object with cost_usd: 0.02 beside it
//   badreply     the text "nonsense"
//   other-tool   offers the tool "x"
//   slow <ms>    waits <ms> before answering
//   hang         never answers tools/call
//   echo-voice   answers normally, but writes the call's `voice` argument to <run>/voice-args.json
//   crash        exits before the handshake
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MODE = process.argv[2] ?? 'ok';
const EXTRA = Number(process.argv[3] ?? 0) || 0;
let buf = '';
let out = '';

const send = (m) => {
  out = JSON.stringify(m) + '\n';
  process.stdout.write(out);
};

function answerTheCall(msg) {
  const a = msg.params.arguments;
  const { step, files } = a;
  const ps = files['passages.json']?.passages ?? [];
  const run = process.env.TIMBRE_RUN;
  if (run && ps.length) {
    appendFileSync(path.join(run, 'stub.log'), `${step} ${ps.map((p) => p.id).join(',')}\n`);
  }
  if (!files['passages.json']?.guide) {
    send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'no guide' }] } });
    return;
  }
  let obj;
  if (step === 'writer') {
    const retry = files['notes.json'] !== undefined;
    obj = {};
    for (const p of ps) {
      obj[p.id] = retry ? { text: `Said again, ${p.text}`, round: 2 } : { text: `Put plainly, ${p.text}${p.text.includes('ADDNUM') ? ' 42' : ''}`, round: 1 };
    }
  } else {
    const rw = files['rewrites.json'];
    obj = {};
    for (const p of ps) {
      const failed = step === 'voice' && p.text.includes('FAILVOICE') && rw?.[p.id]?.round === 1;
      obj[p.id] = {
        pass: !failed,
        ...(step === 'voice' && { checks: { 1: 'pass', 2: failed ? 'fail' : 'pass', 3: 'na' } }),
        notes: failed ? 'check 2: start with the point' : 'fine',
        borderline: '',
        advisory: '',
      };
    }
  }
  if (MODE === 'structured') {
    send({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { json: obj, cost_usd: 0.01 }, content: [{ type: 'text', text: JSON.stringify({ json: obj, cost_usd: 0.01 }) }] } });
  } else if (MODE === 'envelope') {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ json: obj, cost_usd: 0.01 }) }] } });
  } else if (MODE === 'plain-cost') {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ ...obj, cost_usd: 0.02 }) }] } });
  } else if (MODE === 'badreply') {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'nonsense' }] } });
  } else {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(obj) }] } });
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  for (;;) {
    const i = buf.indexOf('\n');
    if (i < 0) break;
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined) continue; // notifications/initialized and friends
    if (MODE === 'crash') process.exit(1);
    switch (msg.method) {
      case 'initialize':
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mcpstub', version: '0.0.0' } } });
        break;
      case 'tools/list': {
        const tool = MODE === 'other-tool' ? 'x' : 'answer';
        send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: tool, inputSchema: { type: 'object' } }] } });
        break;
      }
      case 'tools/call': {
        if (MODE === 'echo-voice') {
          const run = process.env.TIMBRE_RUN;
          if (run) writeFileSync(path.join(run, 'voice-args.json'), JSON.stringify(msg.params.arguments.voice ?? null));
        }
        if (MODE === 'slow') setTimeout(() => answerTheCall(msg), EXTRA);
        else if (MODE === 'hang') {
          /* never */
        } else answerTheCall(msg);
        break;
      }
      default:
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `no method ${msg.method} here` } });
    }
  }
});
process.on('SIGTERM', () => process.exit(0));
