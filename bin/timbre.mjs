#!/usr/bin/env node
// timbre: rewrite drafted prose in your own voice, passage by passage, and write nothing you have not approved.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor } from '../src/adapters/index.mjs';
import { applyProposal } from '../src/apply.mjs';
import { findEngine } from '../src/engine.mjs';
import { initVoice, throughModels } from '../src/init.mjs';
import { proposalFromRun, runTimbre } from '../src/run.mjs';
import { readVoice, voiceDir } from '../src/voice.mjs';

const USAGE = `usage:
  timbre init <samples..> [--voice <dir>] [--through "<json>"|<path>]
      a new voice folder from your own writing: the samples copied, and one model call drafts guide.md (a draft
      for you to correct) and a starting rules.json; --through names the channel, a models object like a
      config's "models" (default: claude-code, as signed in to Claude Code)
  timbre guide [--voice <dir>]
      print the voice folder's guide.md
  timbre run <file> [--voice <dir>] [--only <id,id>] [--out <proposal>] [--adapter <markdown|text|lenov|module>] [--slots <n>] [--open no]
      rewrite the file's passages; answer each on the page that opens; ends in a proposal (<file>.timbre.md)
  timbre apply <proposal> [--voice <dir>] [--check "<command>"] [--dry-run]
      write what you approved or edited into the file, back it up first, and log it to the voice folder
  timbre passages <file> [--adapter <markdown|text|lenov|module>]
      list the passages timbre would rewrite, with their ids

lenov's edit proposals go by --adapter lenov on a Proposals/edits/*.md file and take --out for the
timbre proposal (a vault's Proposals/ loads every .md); docs/lenov-proposals.md is the note on the bridge.

The voice folder is --voice, else $TIMBRE_VOICE, else ~/.timbre/default (guide.md, samples/, rules.json, config.json).`;

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '-h' || a === '--help') flags[a.replace(/^-+/, '')] = true;
    else if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      flags[a.slice(2)] = v;
      i++;
    } else pos.push(a);
  }
  return { pos, flags };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parse(rest);
  if (!cmd || flags.h || flags.help || ['help', '-h', '--help'].includes(cmd)) return console.log(USAGE);

  if (cmd === 'passages') {
    if (!pos[0]) throw new Error('timbre passages <file>');
    const adapter = await adapterFor(pos[0], flags.adapter);
    for (const p of adapter.passages(readFileSync(pos[0], 'utf8'), pos[0])) console.log(`${p.id}\t${p.kind}\t${p.text.length > 70 ? `${p.text.slice(0, 69)}…` : p.text}`);
    return;
  }

  if (cmd === 'init') {
    if (!pos.length) throw new Error('timbre init <samples..> (the files whose writing the voice is drawn from)');
    const n = [...new Set(pos)].length;
    const r = await initVoice({ samples: pos, voice: voiceDir(flags.voice), through: throughModels(flags.through) });
    console.log(`timbre init: voice folder ${r.voice} (${n} sample${n === 1 ? '' : 's'} given, ${r.copied.length} copied into samples/)`);
    console.log(`  guide.md: drafted by one model call through ${r.use} (${r.ms ? `${Math.round(r.ms / 100) / 10}s` : 'no clock'}), rules.json started (${Object.keys(r.rulesOf).length || 'no extra'} entries; built-ins always on), feedback.jsonl and backups/ empty`);
    console.log(`DRAFT: ${r.guide} is a draft for you to correct — read it and fix what the model got wrong before any run: it is the contract the reviewers score against.`);
    console.log(`next: correct guide.md (timbre guide prints it), then timbre run <file> --voice ${r.voice}`);
    return;
  }

  if (cmd === 'apply') {
    if (!pos[0]) throw new Error('timbre apply <proposal>');
    const r = await applyProposal(pos[0], { voice: flags.voice, check: flags.check, dryRun: !!flags['dry-run'] });
    const list = (xs) => (xs.length ? xs.join(', ') : 'none');
    console.log(`${flags['dry-run'] ? 'would apply' : 'applied'} to ${r.target}: approved ${list(r.applied)}; edited ${list(r.edited)}; rejected ${list(r.rejected)}; unanswered ${list(r.unanswered)}`);
    for (const s of [...r.skipped, ...r.invalid]) console.log(`  skipped ${s}`);
    for (const x of r.learned?.learned ?? []) console.log(`learned: candidate from ${x.id} — under "${x.wording}", in the guide's Learned from edits`);
    for (const p of r.learned?.promoted ?? []) console.log(p.mode === 'joined' ? `promoted (seen ${p.seen}): "${p.wording}" — seen again, the rule's sources` : `promoted (seen ${p.seen}): "${p.wording}" is a rule now`);
    for (const f of r.learned?.failures ?? []) console.log(`  not learned: ${f}`);
    if (r.backup) console.log(`backup: ${r.backup}`);
    if (r.check) console.log(`check (${r.check.cmd}): ${r.check.ok ? 'passed' : 'FAILED, the file is restored and nothing was logged'}`);
    if (r.restored) {
      console.log(r.check.output);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === 'guide') {
    const voice = readVoice(voiceDir(flags.voice));
    process.stdout.write(readFileSync(voice.guide, 'utf8'));
    return;
  }

  if (cmd === 'run') {
    if (!pos[0]) throw new Error('timbre run <file>');
    const file = pos[0];
    const voice = readVoice(voiceDir(flags.voice));
    const adapter = await adapterFor(file, flags.adapter);
    const engine = findEngine();
    // The engine opens its own page; this CLI only relays the desk's address to the user and opens it.
    // The person below is the user at that page: it resolves with what the desk saw them answer.
    const person = (item, answer) => answer;
    let run;
    const stop = () => {
      run ??= process.env.TIMBRE_RUN;
      if (run) {
        const r = proposalFromRun({ run, out: flags.out });
        console.log(`stopped; proposal so far: ${r.file} (${r.answered} answered)`);
      }
      process.exit(130);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const only = flags.only?.split(',').map((s) => s.trim()).filter(Boolean);
    console.log(`timbre: ${file}, voice ${voice.dir}`);
    const res = await runTimbre({
      file,
      voice,
      adapter,
      engine,
      person,
      only,
      slots: flags.slots && Number(flags.slots),
      out: flags.out,
      onDesk: (url) => {
        if (process.platform === 'darwin' && flags.open !== 'no') spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
      },
      onAnswer: (id, t) => console.log(`answered ${id}: ${t === '' ? 'no' : 'yes'}`),
    });
    const p = res.proposal;
    console.log(`proposal: ${p.file}`);
    console.log(`${res.passages} passages: ${p.ready} ready, ${p.look} look, ${p.flagged} flagged; ${p.answered} answered on the page`);
    console.log(`model calls: ${res.costs.calls}${res.costs.failed ? ` (${res.costs.failed} failed)` : ''}${res.costs.usd != null ? `, $${res.costs.usd}` : ''}; run folder ${res.run}`);
    for (const e of res.errors) console.log(`  error ${e}`);
    console.log(`next: answer any blank Answer: lines, then timbre apply ${path.relative(process.cwd(), p.file)}`);
    return;
  }

  throw new Error(`unknown command "${cmd}"\n\n${USAGE}`);
}

main().catch((e) => {
  console.error(`timbre: ${e.message}`);
  process.exit(1);
});
