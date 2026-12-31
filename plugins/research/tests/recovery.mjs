import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { Context } from "@deepseek-ai/cordis";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import { chromium } from "@playwright/test";
import { capsule, digest, isolated, strategy, strategyPath } from "../dist/isolated.js";
import { protectedSources, snapshot, sourceCut, verifyModel, verifyStrategy } from "../dist/repair-verification.js";

const root = resolve(".");
const options = { skip: !!process.versions.bun, timeout: 60000 };

async function fixture() {
  await mkdir(join(root, ".research", "recovery-verification"), { recursive: true });
  const directory = await mkdtemp(join(root, ".research", "recovery-verification", "workspace-"));
  await snapshot(root, directory);
  await symlink(join(root, "node_modules"), join(directory, "node_modules"), "dir");

  return directory;
}

async function local() {
  const ctx = new Context();
  await ctx.plugin(LocalSubprocess).await();

  return ctx;
}

test("candidate execution confines credentials, writes, source IDs and cancellation", options, async () => {
  const workspace = await fixture();
  const ctx = await local();
  process.env.REPAIR_DUMMY_SECRET = "DUMMY-TEST-ONLY";

  try {
    const observed = JSON.parse(await isolated(ctx, workspace, ["/runtime/node", "-e", `
      const fs=require('node:fs');let writable=true;try{fs.writeFileSync('/work/escape','DUMMY')}catch{writable=false}
      console.log(JSON.stringify({secret:process.env.REPAIR_DUMMY_SECRET??null,home:process.env.HOME,writable,
        host:fs.existsSync(${JSON.stringify(join(root, "package.json"))})}));`], AbortSignal.timeout(10000)));

    assert.deepEqual(observed, { secret: null, home: "/tmp", writable: false, host: false });
    await assert.rejects(isolated(ctx, workspace, ["/runtime/node", "-e", "setInterval(()=>{},1000)"], AbortSignal.timeout(50)));
    const cpuLimit = ["/usr/bin/prlimit", "--cpu", "--noheadings", "--output", "SOFT"];
    assert.equal((await isolated(ctx, workspace, cpuLimit, new AbortController().signal)).trim(), "10");
    assert.equal((await isolated(ctx, workspace, cpuLimit, new AbortController().signal, { seconds: "gpu" })).trim(), "unlimited");
    await assert.rejects(isolated(ctx, workspace, ["/usr/bin/sleep", "30"], AbortSignal.timeout(100), { seconds: "gpu" }), /abort|timeout/i);
    const paper = { blocks: [{ id: "known", text: "DoRA magnitude commonsense Table 8:" }] };
    const worker = await readFile(join(root, "plugins/research/src/policy-worker.ts"), "utf8");
    const source = await readFile(join(root, strategyPath), "utf8");
    const code = await capsule(workspace, source, worker);
    assert.equal((await strategy(ctx, code, paper, "hyperparameters", AbortSignal.timeout(10000))).blocks[0].id, "known");

    for (const ids of [["forged"], ["known", "known"]]) {
      const bad = await capsule(workspace, `export function extract(){return {ids:${JSON.stringify(ids)},instructions:'DUMMY',maxTokens:16000}}`, worker);
      await assert.rejects(strategy(ctx, bad, paper, "hyperparameters", AbortSignal.timeout(10000)), /fabricated or duplicate/);
    }

    const stage = join(workspace, "candidate");
    await snapshot(root, stage);
    const receipt = await verifyStrategy(ctx, workspace, stage, paper, worker, AbortSignal.timeout(30000));
    assert.deepEqual(receipt.sections, ["overview", "method", "experiments", "hyperparameters"]);
  } finally {
    delete process.env.REPAIR_DUMMY_SECRET;
    await ctx.fiber.dispose();
  }
});

const restoredWorkspace=process.env.DSH_RECOVERY_RESTORE_WORKSPACE;

test(restoredWorkspace ? "restored DSH recovery opens plan and native conversation" : "live DSH diagnoses, edits, verifies and resumes without granting approval", {
  skip: (!restoredWorkspace && process.env.DSH_VERIFY_RECOVERY !== "1") || !!process.versions.bun, timeout: 1200000,
}, async () => {
  const workspace = restoredWorkspace ? resolve(restoredWorkspace) : await fixture();
  let beforeHash;
  let restored;

  if(restoredWorkspace) {
    restored=JSON.parse(await readFile(join(workspace,"observed-run.json"),"utf8"));
    assert.equal(restored.status,"planned");
    beforeHash=restored.events.find(e=>e.kind==="repair_applied").before;
  } else {
    const source = await readFile(join(workspace, strategyPath), "utf8");
    const bad = source.replace("/Table 8:|hyperparameter|warmup/iu", "/DUMMY_BROKEN_SELECTION/u");

    assert.notEqual(bad, source);
    beforeHash=digest(bad);
    await writeFile(join(workspace, strategyPath), bad);
  }

  const home = join(workspace, "dsh");
  const profile = join(home, "profiles/research");

  if(!restoredWorkspace) {
    await mkdir(profile, { recursive: true });
    await copyFile(join(root, "dsh/profiles/research/package.json"), join(profile, "package.json"));
    await symlink(join(root, "dsh/profiles/research/node_modules"), join(profile, "node_modules"), "dir");
    const patch = await readFile(join(root, "dsh/profiles/research/cordis.patch.yml"), "utf8");
    await writeFile(join(profile, "cordis.patch.yml"), `${patch}\n- id: research-workspace\n  config:\n    workspace: ${JSON.stringify(workspace)}\n`);
  }

  const protectedCut = await sourceCut(workspace, protectedSources);

  const child = spawn("node", ["node_modules/@deepseek-ai/dsh/lib/bin.js", "--profile", "research", "--no-open", "--port", "0"], {
    cwd: root, env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1", ARCHIFY_UPDATE_CHECK_DISABLED: "1", ADAPTER_VERIFY_TRAINING: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", part => { stderr = (stderr + part).slice(-64000); });
  const closed = new Promise(resolve => child.once("close", resolve));
  const deadline = AbortSignal.timeout(1100000);
  deadline.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
  let browser;
  let drain;

  try {
    let output = "";
    let entry;

    for await (const part of child.stdout.iterator({ destroyOnReturn: false })) {
      output += part;
      const match = output.match(/dsh web: (https?:\/\/\S+)/u);

      if (match) { entry = new URL(match[1]); break; }
    }

    assert.ok(entry, "Native DSH did not announce startup; inspect its private stderr artifact.");
    drain = (async () => { for await (const _part of child.stdout) { /* Keep the owned pipe drained. */ } })();
    entry.hostname = "127.0.0.1";
    browser = await chromium.launch({ chromiumSandbox: true });
    const page = await browser.newPage();
    await page.goto(entry.href);
    let id=restored?.id;

    if(!id) {
      const started = await page.request.post(new URL("/api/experiment/start", entry).href, { data: { paper_url: "https://arxiv.org/html/2402.09353v6" } });

      assert.equal(started.status(), 202);
      id=(await started.json()).id;
    }

    console.log(`Native DSH recovery run: ${id}`);
    let state;

    for (;;) {
      deadline.throwIfAborted();
      state = await (await page.request.get(new URL(`/api/experiment/run?id=${id}`, entry).href)).json();

      if (!["extracting", "repairing", "training"].includes(state.status)) break;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    await writeFile(join(workspace, "observed-run.json"), JSON.stringify(state, null, 2));
    assert.equal(state.status, "planned", state.error);
    assert.ok(state.events.some(e => e.kind === "diagnosis" && e.message && e.evidence));
    assert.ok(state.events.some(e => e.kind === "repair_verification"));
    assert.ok(state.events.some(e => e.kind === "repair_applied" && e.before !== e.after));
    assert.equal(await sourceCut(workspace, protectedSources), protectedCut);
    assert.ok(state.repair_attempts >= 1 && state.repair_attempts <= 2);
    await assert.rejects(readFile(join(workspace, ".research/experiments", id, "approval.json")), { code: "ENOENT" });
    await assert.rejects(readFile(join(workspace, ".research/experiments", id, "result.json")), { code: "ENOENT" });
    assert.notEqual(digest(await readFile(join(workspace, strategyPath))), beforeHash);

    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(id => localStorage.setItem("adapter-experiment", id), id);
      await page.reload();
      await page.getByText("Cause of failure", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: join(workspace, `recovery-${width}.png`), fullPage: true });
    }

    const conversationErrors=[];

    page.context().on("page", opened=>{
      opened.on("pageerror",error=>conversationErrors.push({error:error.message}));
      opened.on("response",response=>{if(response.status()>=400)conversationErrors.push({path:new URL(response.url()).pathname,status:response.status()});});
      opened.on("requestfailed",request=>conversationErrors.push({path:new URL(request.url()).pathname,error:request.failure()?.errorText}));
    });
    const popup=page.waitForEvent("popup");

    await page.getByRole("link",{name:"DSH recovery chat"}).first().click();
    const conversation=await popup;

    assert.equal(new URL(conversation.url()).searchParams.get("session"),state.events.find(e=>e.kind==="diagnosis").session_id);

    try {
      await conversation.getByText("Trajectory",{exact:true}).click();
      await conversation.getByText("repair_diagnose",{exact:true}).first().waitFor({timeout:30000});
    }
    finally {
      await conversation.screenshot({path:join(workspace,"recovery-conversation.png"),fullPage:true});
      await writeFile(join(workspace,"conversation-diagnostics.json"),JSON.stringify({title:await conversation.title(),errors:conversationErrors},null,2),{mode:0o600});
    }

    console.log(`Verified recovery evidence: ${workspace}`);
  } finally {
    await browser?.close();
    child.kill("SIGTERM");
    await closed;
    await drain;
    await writeFile(join(workspace, "backend.stderr"), stderr, { mode: 0o600 });
  }
});

test("native model candidate builds offline and verifies paired GPU checkpoints", {
  skip: !process.env.DSH_RECOVERY_APPROVED_RUN || !!process.versions.bun, timeout: 660000,
}, async () => {
  const id=process.env.DSH_RECOVERY_APPROVED_RUN;
  assert.match(id,/^session-[0-9a-f-]{36}$/);
  const previous=join(root,".research/experiments",id);
  const plan=await readFile(join(previous,"plan.json"));
  const approval=JSON.parse(await readFile(join(previous,"approval.json"),"utf8"));
  assert.equal(approval.plan_sha256,digest(plan));
  assert.equal(approval.paper_sha256,JSON.parse(plan).paper_sha256);
  const workspace=await fixture();
  await mkdir(join(workspace,".research/experiments"),{recursive:true});
  await symlink(join(root,".research/experiments/cache"),join(workspace,".research/experiments/cache"),"dir");
  const stage=join(workspace,"candidate");
  await snapshot(root,stage);
  const ctx=await local();

  try {
    const receipt=await verifyModel(ctx,workspace,stage,plan,AbortSignal.timeout(630000));
    assert.equal(receipt.kind,"model");
    assert.equal(receipt.candidate.gpu.cpu_fallback,false);
    assert.equal(receipt.candidate.paired_steps,1);
    await writeFile(join(workspace,"model-verification.json"),JSON.stringify(receipt,null,2));
    console.log(`GPU candidate verification evidence: ${workspace}`);
  } finally {await ctx.fiber.dispose();}
});
