// Opt-in, real inference. Attach only to the supplied Chromium page, never the browser.
import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { sha, validateStudy, validateBundle } from "../../dist/study-paper.js";
import { teamFindings } from "../../dist/study-team.js";

const [target, pilot, ...papers] = process.argv.slice(2);

assert.match(target, /^[A-F0-9]{32}$/u);

assert.match(pilot, /^session-[a-f0-9-]{36}$/u);

assert.ok(papers.length > 0 && papers.length <= 10 && papers.every(id => /^\d{4}\.\d{4,5}v\d+$/u.test(id)));

assert.equal(new Set(papers.map(id => id.split("v")[0])).size, papers.length);

const folder = `.research/robustness/${pilot}`;

await mkdir(folder, { recursive: true });

const log = `${folder}/runs.jsonl`;

const history = (await readFile(log, "utf8").catch(error => {
  if (error.code !== "ENOENT") throw error;

  return "";
})).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

const queue = ["pilot", ...papers];
const socket = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${target}`);
const closed = new AbortController();

socket.addEventListener("close", () => closed.abort(), { once: true });

await once(socket, "open", { signal: closed.signal });

let sequence = 0;

async function ui(expression) {
  const id = ++sequence;
  const guarded = `location.origin === 'http://127.0.0.1:9000' && location.pathname === '/' && document.querySelector('main[data-study]') ? (${expression}) : null`;
  socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: guarded, returnByValue: true } }));
  const [event] = await once(socket, "message", { signal: AbortSignal.any([closed.signal, AbortSignal.timeout(15000)]) });
  const reply = JSON.parse(event.data);
  assert.equal(reply.id, id);
  const value = reply.result?.result.value;
  assert.ok(value != null, "The study tab changed; batch paused");

  return value;
}

async function record(data) {
  const entry = { time: new Date().toISOString(), ...data };
  await appendFile(log, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  console.log(entry);
}

async function start(previous, paper) {
  const url = `https://arxiv.org/abs/${paper}`;
  const previousUrl = `https://arxiv.org/abs/${queue[queue.indexOf(paper) - 1]}`;

  const clicked = await ui(`(() => {
    const main = document.querySelector('main');
    if (main.dataset.study !== '${previous}' || main.dataset.page !== 'Progress' || document.querySelector('dialog[open], #help:not([hidden])')) return false;
    const input = document.querySelector('#paper-url');
    if (input.disabled || (input.value && input.value !== '${previousUrl}')) return false;
    document.querySelector('button[aria-label="Home"]').click();
    input.value = '${url}';
    input.dispatchEvent(new Event('input', {bubbles:true}));
    input.form.querySelector('button[type="submit"]').click();
    return true;
  })()`);

  assert.ok(clicked, "The study tab is in use; batch paused");

  for (let i = 0; i < 45; i++) {
    await wait(1000);
    const id = await ui("document.querySelector('main').dataset.study");

    if (id !== previous && /^session-[a-f0-9-]{36}$/u.test(id)) return id;
  }

  throw new Error("No new study appeared; inspect before restarting");
}

async function resumePilot(previous) {
  const selected = await ui(`(() => {
    const main = document.querySelector('main');
    const picker = document.querySelector('#history');
    if (main.dataset.study !== '${previous}' || main.dataset.page !== 'Progress' || document.querySelector('dialog[open], #help:not([hidden])') || picker.disabled) return false;
    if (![...picker.options].some(option => option.value === '${pilot}')) return false;
    document.querySelector('button[aria-label="Home"]').click();
    picker.value = '${pilot}';
    picker.dispatchEvent(new Event('change', {bubbles:true}));
    return true;
  })()`);

  assert.ok(selected, "The previous study changed; batch paused");

  for (let i = 0; i < 30; i++) {
    await wait(1000);

    const resumed = await ui(`(() => {
      const button = document.querySelector('.run .actions button.primary');
      if (document.querySelector('main').dataset.study !== '${pilot}' || button?.textContent !== 'Resume planning' || button.disabled) return false;
      button.click();
      return true;
    })()`);

    if (resumed) {
      await wait(3000);
      const run = JSON.parse(await readFile(`.research/studies/${pilot}/run.json`, "utf8"));
      assert.equal(run.status, "extracting");
      await record({ event: "resume", id: pilot, paper: "pilot", requests: run.progress.requests_started });

      return;
    }
  }

  throw new Error("No resumable checkpoint was offered");
}

async function observe(id, paper) {
  const directory = `.research/studies/${id}`;
  const read = async file => JSON.parse(await readFile(`${directory}/${file}`, "utf8"));
  let last;

  for (;;) {
    const screen = await ui(`(() => {
      const main = document.querySelector('main');
      return {id:main.dataset.study, page:main.dataset.page, stage:document.querySelector('.run [aria-current=step]')?.textContent,
        heading:document.querySelector('.run h2')?.innerText, review:!!document.querySelector('.run > button.primary'),
        error:!!document.querySelector('.run p.error')};
    })()`);

    assert.equal(screen.id, id, "Study changed; batch paused");
    const run = await read("run.json");
    assert.equal(run.id, id);

    if (paper !== "pilot") assert.ok(run.paper_url.endsWith(`/${paper}`));
    const { source_read, source_total, requests_started } = run.progress ?? {};
    const status = run.status;
    const current = { paper, id, status, stage: screen.stage, source_read, source_total, requests_started };

    if (last !== screen.stage) {
      await record({ ...current, event: "stage" });
      last = screen.stage;
    }

    if (["planned", "failed", "cancelled", "interrupted"].includes(status)) {
      const visible = status === "planned" ? screen.review : screen.error || status === "cancelled";

      if (!visible && Date.now() - Date.parse(run.events.at(-1).time) < 120000) { await wait(2500); continue; }

      const reports = run.team?.reports.map(r => r.role) ?? [];

      const summary = { ...current, event: "finish", visible, url: run.paper_url, sha256: run.paper_sha256, reports,
        retries: run.events.filter(e => e.kind === "review_retry").length, errors: run.events.filter(e => e.is_error).length,
        error: run.error?.split(":")[0].slice(0, 90), verified: false };

      if (run.paper_sha256) {
        const source = await read("source.json");
        assert.equal(source.sha256, run.paper_sha256);
        assert.equal(sha(JSON.stringify(source.blocks)), run.team.blocks_sha256);

        if (status === "planned") {
          assert.ok(visible && screen.stage === "Approval");
          assert.equal(source_read, source.blocks.length);
          const plan = await read(`revision-${run.revision}/plan.json`);
          assert.deepEqual(plan.team, run.team);
          assert.deepEqual(plan.study, run.study);
          assert.deepEqual(plan.bundle, run.bundle);
          assert.equal(plan.paper_sha256, source.sha256);
          assert.equal(plan.blocks_sha256, run.team.blocks_sha256);
          const findings = teamFindings(plan.team, source, validateStudy(plan.study, source), validateBundle(plan.bundle), run.revision);
          assert.ok(!findings.some(f => f.level === "block"));
          assert.equal(run.result, undefined);
          summary.verified = true;
        }
      }

      await record(summary);
      assert.notEqual(status, "cancelled", "Stopped by user");

      return;
    }

    assert.ok(["extracting", "implementing"].includes(status));
    await wait(6000, undefined, { signal: closed.signal });
  }
}

try {
  const manifest = { event: "queue", queue, pilot, target };

  if (history.length) assert.deepEqual(history[0].queue, queue);
  else await record(manifest);
  let previous = pilot;

  for (const paper of queue) {
    const existing = history.find(e => e.event === "start" && e.paper === paper);
    const id = existing?.id ?? (paper === "pilot" ? pilot : await start(previous, paper));
    assert.match(id, /^session-[a-f0-9-]{36}$/u);

    if (!existing) await record({ event: "start", paper, id });

    if (!history.some(e => e.event === "finish" && e.id === id)) await observe(id, paper);

    if (process.env.RESEARCH_RESUME_PILOT_AFTER === paper) {
      if (!history.some(e => e.event === "resume" && e.id === pilot)) await resumePilot(id);

      if (history.filter(e => e.event === "finish" && e.id === pilot).length === 1) await observe(pilot, "pilot");
      previous = pilot;
      continue;
    }

    if (process.env.RESEARCH_PAUSE_AFTER === paper) {
      await record({ event: "pause", paper, id });
      break;
    }

    previous = id;
  }

  const results = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line)).filter(row => row.event === "finish");
  const count = process.env.RESEARCH_PAUSE_AFTER ? queue.indexOf(process.env.RESEARCH_PAUSE_AFTER) + 1 : queue.length;
  const latest = [...new Map(results.map(row => [row.id, row])).values()];
  assert.equal(latest.length, count);
  console.log({ tested: latest.length, attempts: results.length, verified: latest.filter(row => row.verified).length, log });

  if (latest.some(row => !row.verified)) process.exitCode = 1;
} finally { socket.close(); }
