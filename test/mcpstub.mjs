// A stand-in MCP model server, for tests: MCP over stdio, one tool ("answer",
// or "x" in the other-tool mode), which answers from the call's arguments the
// way test/stub-model.mjs answers from its folder — so the end-to-end run
// test can go through MCP with the same shapes. The CLI steps too: `init`
// drafts its guide from the call's init.json, `learn` words its rule from the
// call's edit.json, and `echo-call` writes the call's whole arguments to
// $TIMBRE_LOG (what travelled, and what did not).
//   ok           the step's object as the tool's text answer
//   structured   the answer as structuredContent, {json, cost_usd: 0.01}
//   envelope     the answer as text with {json, cost_usd: 0.01}
//   plain-cost   the answer's object with cost_usd: 0.02 beside it
//   badreply     the text "nonsense"
//   other-tool   offers the tool "x"
//   slow <ms>    waits <ms> before answering
//   hang         never answers tools/call
//   echo-voice   answers normally, but writes the call's `voice` argument to <run>/voice-args.json
//   echo-call    answers normally, but writes the call's arguments to $TIMBRE_LOG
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
  let obj;
  if (step === 'init') {
    // The samples came as contents (init.json): the guide names each one's name and text length — the proof they travelled.
    const seen = (files['init.json']?.samples ?? []).map((s) => `${s.name} (${s.text.length})`.replace(/[\n\r]/g, ' ')).join(', ');
    obj = {
      guide: `# Voice guide\n\n## Traits\n\nThe stub writer of ${seen || 'no samples'} is plain and short, and closes on a short line.\n\n## Checklist\n\n1. Says the same thing as the draft (must).\n2. Ends on a short line.\n\n## Guardrails\n\nNo new claims.\n`,
      rules: {},
    };
  } else if (step === 'learn') {
    // The edit came as contents (edit.json): the wording echoes the writer's final — the proof it travelled.
    const e = files['edit.json'] ?? {};
    obj = { [e.id ?? 'x']: `From the passage: ${e.final ?? ''}` };
  } else {
    if (!files['passages.json']?.guide) {
      send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'no guide' }] } });
      return;
    }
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
        const run = process.env.TIMBRE_RUN;
        if (MODE === 'echo-voice') {
          if (run) writeFileSync(path.join(run, 'voice-args.json'), JSON.stringify(msg.params.arguments.voice ?? null));
        } else if (MODE === 'echo-call') {
          const log = process.env.TIMBRE_LOG;
          if (log) writeFileSync(log, JSON.stringify(msg.params.arguments));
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
