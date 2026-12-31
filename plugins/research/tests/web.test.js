import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

test.skipIf(process.env.DSH_VERIFY_WEB !== "1")("project workspace runs through DSH on desktop and portrait without live model inference", async () => {
  await mkdir(".research/web-verification", { recursive: true });
  const home = await mkdtemp(resolve(".research/web-verification/dsh-"));
  const profile = resolve(home, "profiles/research");
  await mkdir(profile, { recursive: true });
  await copyFile("dsh/profiles/research/package.json", resolve(profile, "package.json"));
  await symlink(resolve("dsh/profiles/research/node_modules"), resolve(profile, "node_modules"), "dir");
  const original = await readFile("dsh/profiles/research/cordis.patch.yml", "utf8");
  const dummy = pathToFileURL(resolve("plugins/research/tests/fixtures/dummy-provider.js")).href;
  await writeFile(resolve(profile, "cordis.patch.yml"), `${original}
- id: llm-pi-ai
  disabled: true
- id: agent-default-model
  config:
    provider: dummy-research
    model: DUMMY-workflow
- insert:
    - id: dummy-research-provider
      name: ${JSON.stringify(dummy)}
`);

  const child = Bun.spawn(["node", "node_modules/@deepseek-ai/dsh/lib/bin.js", "--profile", "research", "--no-open", "--port", "0"], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1", ARCHIFY_UPDATE_CHECK_DISABLED: "1" },
    stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(150_000),
  });

  const errors = new Response(child.stderr).text();
  let output = Promise.resolve("");
  let browser;

  try {
    let startup = "";
    let authenticatedUrl;

    for await (const chunk of child.stdout.values({ preventCancel: true })) {
      startup += new TextDecoder().decode(chunk);
      const match = startup.match(/dsh web: (https?:\/\/\S+)/);

      if (match) {
        authenticatedUrl = match[1];
        break;
      }
    }

    output = (async () => {
      let text = "";

      for await (const chunk of child.stdout) text += new TextDecoder().decode(chunk);

      return text;
    })();

    if (!authenticatedUrl) throw new Error("DSH did not announce its authenticated browser entrypoint; see private startup diagnostics.");

    const entrypoint = new URL(authenticatedUrl);
    expect(entrypoint.hostname).toBe("0.0.0.0");
    const socket = Bun.spawnSync(["ss", "-ltn", `sport = :${entrypoint.port}`]);
    expect(socket.exitCode).toBe(0);
    expect(socket.stdout.toString()).toContain(`0.0.0.0:${entrypoint.port}`);
    const unauthenticated = new URL("/api", entrypoint);
    unauthenticated.hostname = "127.0.0.1";
    expect((await fetch(unauthenticated)).status).toBe(401);
    expect((await fetch(new URL("/agent", unauthenticated))).status).toBe(401);
    expect((await fetch(unauthenticated, { headers: { Host: "untrusted.invalid" } })).status).toBe(403);

    const address = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal);

    if (address) {
      const remote = new URL(unauthenticated);
      remote.hostname = address.address;
      expect((await fetch(remote)).status).toBe(403);
    }

    browser = await chromium.launch({ chromiumSandbox: true });
    const page = await browser.newPage({ baseURL: entrypoint.origin });
    const pageErrors = [];
    page.on("pageerror", () => pageErrors.push("uncaught browser error"));

    try {
      await page.goto(authenticatedUrl);
      await page.getByRole("heading", { name: "Track your study from evidence to execution", exact: true }).waitFor();
      await page.getByLabel("Study title", { exact: true }).fill("Software verification: evidence and approval boundaries");
      await page.getByRole("button", { name: "Create study", exact: true }).click();
      await page.getByRole("heading", { name: "1. Add a source", exact: true }).waitFor();
      const researchSession = await page.evaluate(() => localStorage.getItem("research-workflow-session"));
      expect(researchSession).toMatch(/^session-/);
      const actualPaper = process.env.DSH_VERIFY_PAPER === "1";
      await page.getByLabel("Source name", { exact: true }).fill(actualPaper ? "Word2Passage / ACL 2025 (ingestion verification)" : "Software test evidence");

      if (actualPaper) await page.getByLabel("Choose a file (text or PDF)", { exact: true }).setInputFiles(".research/workflow-verification/inputs/word2passage.pdf");
      else await page.getByLabel("Paste text here if you haven’t selected a file", { exact: true }).fill("Software test evidence: first 67.9; second 72.4.");
      await page.getByRole("button", { name: "Add source", exact: true }).click();
      await page.getByRole("heading", { name: actualPaper ? "Word2Passage / ACL 2025 (ingestion verification)" : "Software test evidence", exact: true }).waitFor();
      const readResearch = async () => (await page.request.get(`/api/research/workflow?session=${researchSession}`)).json();
      let research = await readResearch();
      expect(research.state.sources).toHaveLength(1);

      if (actualPaper) {
        expect(research.state.sources[0].pages).toHaveLength(21);
        expect(research.state.sources[0].original_digest).toBe("sha256:9ca81bb8b83ebb7fc62d58bfb210c683586b006e716ccca771ca3efee6ef4163");
      }

      const sourceId = research.state.sources[0].id;
      await page.getByLabel("Select a source", { exact: true }).selectOption(sourceId);
      await page.getByText("Propose observations as JSON", { exact: true }).click();
      const observation = (method, value) => ({ method, task: "information_retrieval", dataset: "SciFact", split: "not_reported", metric: "nDCG@10", metric_version: "not_reported", direction: "higher", cutoff: "10", aggregation: "not_reported", unit: "unknown", value, conditions: {}, evidence: [{ page: actualPaper ? 7 : 1, quote: value }] });
      await page.getByLabel("Observations as a JSON array", { exact: true }).fill(JSON.stringify([observation("BM25", "67.9"), observation("W2P / Llama3.1-8B", "72.4")]));
      await page.getByRole("button", { name: "Save proposals", exact: true }).click();
      await page.getByRole("heading", { name: "BM25 · nDCG@10", exact: true }).waitFor();
      const observations = page.locator(".research-record").filter({ has: page.getByRole("button", { name: "Accept as reviewer", exact: true }) });

      for (let i = 0; i < 2; i++) {
        const checked = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/research/workflow");
        await observations.nth(i).getByLabel("Review notes", { exact: true }).fill("Automated software boundary test only; not scientific ground truth.");
        await observations.nth(i).getByRole("button", { name: "Accept as reviewer", exact: true }).click();
        expect((await checked).status()).toBe(200);
        await observations.nth(i).getByText("Review status: Accepted", { exact: true }).waitFor();
      }

      research = await readResearch();
      await page.getByLabel("First observation", { exact: true }).selectOption(research.state.observations[0].id);
      await page.getByLabel("Second observation", { exact: true }).selectOption(research.state.observations[1].id);
      await page.getByRole("button", { name: "Compare both dimensions", exact: true }).click();
      await page.getByText("Reported results: unknown", { exact: true }).waitFor();
      await page.getByLabel("Research question", { exact: true }).fill("Verify approved retrieval execution, not paper reproduction");
      await page.getByLabel("Registered task", { exact: true }).selectOption("retrieval.rank/v1");
      const retrievalInputs = [{ case_id: "verification-query", payload: { query: "Word2Passage", corpus: [{ id: "relevant", text: "Word2Passage: Word-level Importance Re-weighting for Query Expansion" }, { id: "negative", text: "Negative software test fixture" }] } }];
      await page.getByLabel("Input cases as a JSON array (case_id and payload per case)", { exact: true }).fill(JSON.stringify(retrievalInputs));
      await page.getByLabel("Reference answers as a JSON object keyed by case_id (for retrieval, relevance by document ID)", { exact: true }).fill(JSON.stringify({ "verification-query": { relevant: 1 } }));
      const firstMethod = page.getByRole("group", { name: "First method", exact: true });
      const secondMethod = page.getByRole("group", { name: "Second method", exact: true });
      await firstMethod.getByLabel("Method ID", { exact: true }).fill("bm25-baseline");
      await firstMethod.getByLabel("Implementation ID or Python code", { exact: true }).fill("bm25/v1");
      await secondMethod.getByLabel("Method ID", { exact: true }).fill("reviewed-python");
      await secondMethod.getByLabel("Type", { exact: true }).selectOption("python");
      await secondMethod.getByLabel("Implementation ID or Python code", { exact: true }).fill("def run(inputs):\n return [{'case_id': x['case_id'], 'value': [d['id'] for d in x['payload']['corpus']]} for x in inputs]\n");
      await page.getByRole("button", { name: "Save plan", exact: true }).click();
      const execute = page.getByRole("button", { name: "Run approved plan", exact: true });
      await execute.waitFor();
      expect(await execute.isDisabled()).toBe(true);
      research = await readResearch();
      const unapproved = await page.request.post("/api/research/workflow", { data: { session_id: researchSession, revision: research.revision, action: "execute", payload: { plan_id: research.state.plans[0].id } } });
      expect(unapproved.ok()).toBe(false);
      expect((await readResearch()).revision).toBe(research.revision);
      await page.getByRole("button", { name: "Approve plan as reviewer", exact: true }).click();
      await execute.click();
      await page.getByRole("button", { name: "Recheck saved outputs", exact: true }).waitFor();
      research = await readResearch();
      expect(research.state.attempts[0].results.map(result => result.status)).toEqual(["succeeded", "succeeded"]);
      expect(research.state.attempts[0].results.map(result => result.scoring.metrics["ndcg_at_10/v1"])).toEqual([1, 1]);
      const replayed = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/research/workflow");
      await page.getByRole("button", { name: "Recheck saved outputs", exact: true }).click();
      expect((await replayed).status()).toBe(200);
      expect((await readResearch()).state.attempts).toHaveLength(2);
      const archiveDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Save notebook", exact: true }).click();
      const archive = await archiveDownload;
      const archivePath = await archive.path();
      const archived = JSON.parse(await readFile(archivePath, "utf8"));
      expect(archived.metadata.research_workflow.records.sources).toEqual([]);
      await archive.saveAs(".research/web-verification/research.ipynb");
      await page.reload();
      await page.getByRole("heading", { name: "Software verification: evidence and approval boundaries", exact: true }).waitFor();
      expect((await readResearch()).state.attempts).toHaveLength(2);
      await page.getByLabel("Notebook file", { exact: true }).setInputFiles(archivePath);
      await page.getByRole("button", { name: "Import records", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "Notebook records imported." }).waitFor();
      expect((await readResearch()).state.imports).toHaveLength(1);

      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        await page.screenshot({ path: `.research/web-verification/research-${width}.png`, fullPage: true });
      }

      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.getByRole("link", { name: "Comparison workspace", exact: true }).click();
      await page.getByRole("heading", { name: "Compare two methods", exact: true }).waitFor();
      expect(await page.locator("html").getAttribute("lang")).toBe("en");
      expect(await page.getByRole("combobox", { name: "Comparison task" }).count()).toBe(1);
      expect(await page.locator('[contenteditable="true"][role="textbox"]').count()).toBe(0);
      await page.route("**/api/research/run", route => route.abort());
      await page.getByRole("button", { name: "Run comparison", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "Cannot connect to the server." }).waitFor();
      await page.unroute("**/api/research/run");
      const firstProjection = page.waitForResponse(response => new URL(response.url()).pathname === "/api/research/project");
      await page.getByRole("button", { name: "Run comparison", exact: true }).click();
      expect((await firstProjection).status()).toBe(200);
      await page.locator(".status").filter({ hasText: /^(Completed|Failed)$/ }).waitFor();

      expect(await page.locator(".status").textContent()).toBe("Completed");
      expect(await page.locator("tbody tr").count()).toBe(2);
      const session = await page.evaluate(() => localStorage.getItem("research-session:numeric.sort/v1"));
      const observed = await (await page.request.get(`/api/research/project?session=${session}`)).json();
      expect(observed.task).toEqual({ profile: "numeric.sort/v1", mode: "fixture" });
      expect(observed.comparison.observed.runtime.backend).toBe("native_python");
      await page.reload();
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      expect(await page.evaluate(() => localStorage.getItem("research-session:numeric.sort/v1"))).toBe(session);

      const downloaded = page.waitForEvent("download").catch(() => undefined);
      const notebookResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/research/notebook");
      await page.getByRole("button", { name: "Save notebook for Jupyter", exact: true }).click();
      expect((await notebookResponse).status()).toBe(200);
      const file = await downloaded;
      expect(file).toBeDefined();
      const exported = JSON.parse(await readFile(await file.path(), "utf8"));
      expect(exported.cells.some(cell => cell.id === "fixture-runtime")).toBe(true);
      expect(exported.cells.filter(cell => cell.cell_type === "code").every(cell => cell.execution_count === null && cell.outputs.length === 0)).toBe(true);
      await mkdir(".research/web-verification", { recursive: true });
      await file.saveAs(".research/web-verification/comparison-jupyter.ipynb");

      await page.getByRole("link", { name: "User guide", exact: true }).click();
      await page.getByRole("heading", { name: "Compare methods, ask questions and save results", exact: true }).waitFor();
      await page.getByRole("link", { name: "Comparison workspace", exact: true }).click();
      await page.getByRole("link", { name: "How to read the results", exact: true }).click();
      await page.getByRole("heading", { name: "How to read the example results", exact: true }).waitFor();
      await page.getByRole("combobox", { name: "Comparison task" }).selectOption("text.unique_tokens/v1");
      await page.getByRole("button", { name: "Run comparison", exact: true }).click();
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      expect(await page.locator("tbody tr").count()).toBe(2);
      const fractions = await page.locator("tbody tr td:last-child").allTextContents();
      expect(fractions[0]).not.toBe(fractions[1]);

      const invalid = await page.request.post("/api/research/run", { data: { profile: "untrusted.py", mode: "fixture" } });
      expect(invalid.status()).toBe(400);

      await page.getByRole("combobox", { name: "Comparison task" }).selectOption("numeric.sort/v1");
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      await page.getByRole("combobox", { name: "Run mode" }).selectOption("agent");
      await page.getByRole("button", { name: "Run comparison with AI", exact: true }).click();
      await page.locator(".status").filter({ hasText: /^(Completed|Failed|Run limit reached|No comparison results)$/ }).waitFor();


      expect(await page.locator(".status").textContent()).toBe("Completed");
      expect(await page.locator("tbody tr").count()).toBe(2);
      const conversation = page.frameLocator('iframe[title="DSH chat"]');
      await conversation.locator("[data-composer-input]").waitFor();
      await conversation.getByText("DUMMY test: Retrieved actual results from the comparison tool.", { exact: false }).first().waitFor();
      expect(await conversation.locator("html").getAttribute("lang")).toBe("en");
      await conversation.getByRole("button", { name: "Send message", exact: true }).waitFor();
      await conversation.getByText("Automation tasks", { exact: true }).waitFor();
      await conversation.getByText("More", { exact: true }).waitFor();
      expect(await conversation.locator("[data-composer-input]").getAttribute("data-placeholder")).toContain("Message or run a task");
      await conversation.getByText("Trajectory", { exact: true }).click();
      await conversation.getByRole("toolbar", { name: "Trajectory toolbar", exact: true }).waitFor();
      await conversation.getByText("Chat", { exact: true }).click();
      const processes = conversation.locator("[data-turn-process], [data-process-activity]");

      for (let index = 0; index < await processes.count(); index++) {
        const process = processes.nth(index);

        if (await process.isVisible() && await process.getAttribute("aria-expanded") === "false") await process.click();
      }

      await conversation.locator('[data-tool="research_compare_fixture"]').waitFor();
      const agentSession = await page.evaluate(() => localStorage.getItem("research-session:numeric.sort/v1"));
      const agentView = await (await page.request.get(`/api/research/project?session=${agentSession}`)).json();
      expect(agentView.task.mode).toBe("agent");
      expect(agentView.logs).toContain("Running tool: research_compare_fixture");
      expect(agentView.comparison.observed.runs.every(run => run.profile_id === "numeric.sort/v1")).toBe(true);
      const composer = conversation.locator("[data-composer-input]");
      await composer.fill("DUMMY follow-up question: What are the limits of the recorded comparison results?");
      await composer.press("Enter");
      await conversation.getByText("DUMMY test: Answered a follow-up", { exact: false }).first().waitFor();
      expect(await conversation.getByText("DUMMY test: Answered a follow-up in the same conversation.", { exact: false }).count()).toBe(0);
      await page.locator(".status").filter({ hasText: /^Running$/ }).waitFor();
      await conversation.getByText("DUMMY test: Answered a follow-up in the same conversation.", { exact: false }).first().waitFor();
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      const followup = await (await page.request.get(`/api/research/project?session=${agentSession}`)).json();
      expect(followup.comparison.run_id).toBe(agentView.comparison.run_id);
      expect(followup.logs.filter(line => line === "Running tool: research_compare_fixture")).toHaveLength(1);
      await page.reload();
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      await conversation.getByText("DUMMY test: Answered a follow-up in the same conversation.", { exact: false }).first().waitFor();

      await page.getByRole("combobox", { name: "Run mode" }).selectOption("fixture");
      await page.waitForResponse(response => new URL(response.url()).pathname === "/api/research/project");
      expect(await page.getByRole("combobox", { name: "Run mode" }).inputValue()).toBe("fixture");
      await page.getByRole("combobox", { name: "Run mode" }).selectOption("agent");

      const opened = page.waitForEvent("popup");
      await page.getByRole("link", { name: "Open chat in a new tab", exact: true }).click();
      const standalone = await opened;
      await standalone.getByText("DUMMY test: Answered a follow-up in the same conversation.", { exact: false }).first().waitFor();
      expect(new URL(standalone.url()).searchParams.get("session")).toBe(agentSession);
      expect(await standalone.locator("html").getAttribute("lang")).toBe("en");
      await standalone.close();

      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `.research/web-verification/agent-${width}.png`, fullPage: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        expect(await conversation.locator("html").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      }

      await page.getByRole("button", { name: "Run comparison with AI", exact: true }).click();
      await conversation.locator("[data-composer-input]").waitFor();
      await conversation.getByText("Run research_compare_fixture exactly once for the selected task numeric.sort/v1.", { exact: false }).first().waitFor();
      expect(await page.locator(".status").textContent()).toBe("Running");
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: ".research/web-verification/agent-running-375.png", fullPage: true });
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await page.locator(".status").filter({ hasText: /^Stopped$/ }).waitFor();

      await page.getByRole("button", { name: "Run comparison with AI", exact: true }).click();
      await page.locator(".status").filter({ hasText: /^Run limit reached$/ }).waitFor();
      const limitedId = await page.evaluate(() => localStorage.getItem("research-session:numeric.sort/v1"));
      const limited = await (await page.request.get(`/api/research/project?session=${limitedId}`)).json();
      expect(limited.logs.filter(line => line === "Running tool: research_compare_fixture")).toHaveLength(2);
      expect(limited.logs.filter(line => line === "Tool completed")).toHaveLength(1);

      await page.getByRole("button", { name: "Run comparison with AI", exact: true }).click();
      await page.locator(".status").filter({ hasText: /^No comparison results$/ }).waitFor();
      expect(await page.locator("tbody tr").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Save notebook for Jupyter", exact: true }).count()).toBe(0);
      await page.getByRole("combobox", { name: "Comparison task" }).selectOption("text.unique_tokens/v1");
      await page.locator(".status").filter({ hasText: /^Completed$/ }).waitFor();
      await page.getByRole("link", { name: "Native execution", exact: true }).click();
      const gpuResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/research/gpu");
      await page.getByRole("button", { name: "Check GPU environment", exact: true }).click();
      const gpu = await gpuResponse;
      expect(gpu.status()).toBe(process.env.RESEARCH_NATIVE_EXECUTABLE ? 200 : 503);

      if (gpu.ok()) {
        const inspection = await gpu.json();
        expect(inspection.runtime).toBe("native-wgpu");
        expect(inspection.training_verified).toBe(false);
        expect(inspection.cpu_training_fallback).toBe(false);
        expect(inspection.adapters.every(adapter => adapter.hardware === ["DiscreteGpu", "IntegratedGpu"].includes(adapter.device_type))).toBe(true);
        await page.getByText('"native-wgpu"', { exact: false }).waitFor();
      } else {
        await page.getByRole("alert").filter({ hasText: "native desktop app" }).waitFor();
      }

      await page.getByRole("link", { name: "User guide", exact: true }).click();
      await page.getByRole("heading", { name: "Compare methods, ask questions and save results", exact: true }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: ".research/web-verification/docs-375.png", fullPage: true });
    } catch (error) {
      console.info(JSON.stringify({ uiFailure: error.message.replace(/https?:\/\/\S+/g, "[URL]") }));
      await mkdir(".research/web-verification", { recursive: true });
      await page.screenshot({ path: ".research/web-verification/failure.png", fullPage: true });
      throw new Error("Project UI verification failed; the temporary authentication URL is omitted.");
    }

    await mkdir(".research/web-verification", { recursive: true });

    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `.research/web-verification/${width}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }

    expect(pageErrors).toEqual([]);
    console.info(JSON.stringify({ browser: "chromium", viewports: [1440, 375], uncaughtErrors: pageErrors.length }));
  } finally {
    await browser?.close();
    child.kill("SIGINT");
    await child.exited;
    await mkdir(".research/web-verification", { recursive: true });
    await writeFile(".research/web-verification/startup.stderr", await errors, { mode: 0o600 });
    await writeFile(".research/web-verification/runtime.stdout", await output, { mode: 0o600 });
  }
}, 155_000);
