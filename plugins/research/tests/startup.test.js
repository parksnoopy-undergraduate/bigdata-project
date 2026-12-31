import { expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { reviewSurface } from "../dist/review.js";

// Read-only startup regression: no extraction request, model call or GPU work.
test.skipIf(process.env.DSH_VERIFY_WEB !== "1")("desktop backend announces an authenticated URL and mounts the paper app", async () => {
  const evidenceDirectory = resolve(".research/startup-verification");
  await mkdir(evidenceDirectory, { recursive: true });
  const home = await mkdtemp(resolve(evidenceDirectory, "dsh-"));
  const profile = resolve(home, "profiles/research");
  await mkdir(profile, { recursive: true });
  await copyFile("dsh/profiles/research/package.json", resolve(profile, "package.json"));
  await symlink(resolve("dsh/profiles/research/node_modules"), resolve(profile, "node_modules"), "dir");
  const patch = await readFile("dsh/profiles/research/cordis.patch.yml", "utf8");
  await writeFile(resolve(profile, "cordis.patch.yml"), `${patch}\n- id: llm-pi-ai\n  disabled: true\n`);

  const child = Bun.spawn(["node", "node_modules/@deepseek-ai/dsh/lib/bin.js", "--profile", "research", "--no-open", "--port", "0"], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1", ARCHIFY_UPDATE_CHECK_DISABLED: "1" },
    stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(40_000),
  });

  const errors = new Response(child.stderr).text();
  const decoder = new TextDecoder();
  let browser;
  let drain = Promise.resolve();

  try {
    let startup = "";
    let entry;

    for await (const part of child.stdout.values({ preventCancel: true })) {
      startup += decoder.decode(part);
      const match = startup.match(/dsh web: (https?:\/\/\S+)/u);

      if (match) {
        entry = new URL(match[1]);
        break;
      }
    }

    drain = (async () => { for await (const part of child.stdout) decoder.decode(part); })();

    // This fails for the missing startup handoff without exposing its token.
    if (!entry) throw new Error("Backend did not announce an authenticated startup URL");
    entry.hostname = "127.0.0.1";
    expect((await fetch(new URL("/api/experiment/runs", entry))).status).toBe(401);
    browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROMIUM_PATH,
      args: ["--enable-gpu", "--disable-software-rasterizer", "--use-angle=vulkan", "--enable-features=Vulkan", "--ozone-platform=headless"] });
    const context = await browser.newContext({ colorScheme: "dark" });
    const page = await context.newPage();

    const renderer = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl");

      return gl?.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL);
    });

    expect(renderer).toBeTruthy();
    expect(renderer).not.toMatch(/swiftshader|llvmpipe|software|lavapipe/iu);
    const failures = [];
    page.on("pageerror", error => failures.push(error.message));
    page.on("requestfailed", request => failures.push(new URL(request.url()).pathname));
    page.on("response", response => {
      if (response.status() >= 400) failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    const local = new URL("/", entry);
    const proxy = { "X-Forwarded-For": "192.0.2.1", "Sec-Fetch-Site": "same-origin" };
    expect((await page.request.get(local.href, { headers: proxy })).status()).toBe(401);
    expect((await page.request.get(new URL("/index.html", local).href, { headers: proxy })).status()).toBe(401);
    expect((await page.request.get(local.href, { headers: { "Sec-Fetch-Site": "cross-site" } })).status()).toBe(403);
    const external = Object.values(networkInterfaces()).flat().find(n => n?.family === "IPv4" && !n.internal);

    if (external) {
      const remote = new URL("/index.html", local);
      remote.hostname = external.address;
      const response = await page.request.get(remote.href, { headers: { Host: local.host, "Sec-Fetch-Site": "same-origin" } });
      expect([401, 403]).toContain(response.status());
    }

    expect((await page.goto(local.href)).status()).toBe(200);
    expect(await page.evaluate(async () => (await fetch("/api/experiment/runs")).status)).toBe(200);
    expect((await page.request.get(new URL("/api/experiment/runs", entry).href)).status()).toBe(401);
    expect(await page.locator("html").getAttribute("lang")).toBe("en");
    expect(await page.title()).toBe("Research Method Comparison");
    await page.getByRole("heading", { name: "Start a comparison experiment from a paper", exact: true }).waitFor();
    expect(await page.getByLabel("Paper URL", { exact: true }).inputValue()).toBe("");
    expect(await page.locator("input").count()).toBe(1);


    // Theme checks stay read-only: they must not start extraction or GPU work.
    await page.evaluate(async () => {
      for (const font of ['400 17px Inter', '700 15px Inter', '400 22px "Libre Baskerville"', '700 40px "Libre Baskerville"', '400 15px "Source Code Pro"']) await document.fonts.load(font);
      await document.fonts.ready;
    });
    const layouts = [];

    for (const width of [1440, 768, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

      const layout = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const main = document.querySelector("main");
        const heading = getComputedStyle(document.querySelector("h1"));
        const button = getComputedStyle(document.querySelector('button[type="submit"]'));
        const input = document.querySelector("#paper-url");
        const control = getComputedStyle(input);

        return {
          width: innerWidth, contentWidth: main.getBoundingClientRect().width,
          background: root.backgroundColor, bodyBackground: getComputedStyle(document.body).backgroundColor, text: root.color,
          fontSize: root.fontSize, lineHeight: root.lineHeight,
          headingFont: heading.fontFamily, bodyFont: root.fontFamily,
          buttonBackground: button.backgroundColor, buttonRadius: button.borderRadius,
          buttonShadow: button.boxShadow, inputHeight: input.getBoundingClientRect().height,
          inputRadius: control.borderRadius, sectionPadding: getComputedStyle(document.querySelector("section")).paddingTop,
          describedBy: input.getAttribute("aria-describedby"),
        };
      });

      expect(layout.contentWidth).toBeCloseTo(width > 1023 ? width * 0.8 : width - (width <= 600 ? 32 : 48));
      expect(layout.background).toBe("rgb(250, 250, 249)");
      expect(layout.bodyBackground).toBe(layout.background);
      expect(layout.text).toBe("rgb(28, 25, 23)");
      expect(layout.fontSize).toBe("17px");
      expect(Number.parseFloat(layout.lineHeight)).toBeCloseTo(30.6);
      expect(layout.headingFont).toContain("Libre Baskerville");
      expect(layout.bodyFont).toContain("Inter");
      expect(layout.buttonBackground).toBe("rgb(0, 108, 99)");
      expect(layout.buttonRadius).toBe("0px");
      expect(layout.inputRadius).toBe("0px");
      expect(layout.buttonShadow).toBe("none");
      expect(layout.inputHeight).toBeGreaterThanOrEqual(48);
      expect(layout.sectionPadding).toBe("16px");
      expect(layout.describedBy).toBe("paper-help paper-error");
      layouts.push(layout);
      await page.screenshot({ path: resolve(evidenceDirectory, `startup-${width}.png`), fullPage: true });
    }

    await page.emulateMedia({ colorScheme: "light" });
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(250, 250, 249)");
    await page.getByLabel("Paper URL", { exact: true }).focus();
    await page.keyboard.press("Tab");
    expect(await page.getByRole("button", { name: "Extract plan from paper", exact: true }).evaluate(el => el.matches(":focus-visible"))).toBe(true);
    await writeFile(resolve(evidenceDirectory, "layout.json"), JSON.stringify(layouts, null, 2));
    await page.reload();
    await page.getByRole("heading", { name: "Start a comparison experiment from a paper", exact: true }).waitFor();
    expect(failures).toEqual([]);

    // Display-only fixtures, not agent output or scientific measurements.
    // Intercept local fixture decisions. Never send approval or train a model.
    const fixtureId = "session-00000000-0000-4000-8000-000000000000";
    const evidence = { source_id: "DUMMY-UI-ONLY", quote: "For UI testing only. This is not an actual paper excerpt or training result." };

    const paperPlan = {
      title: "DUMMY UI test", question: "The number of methods and the conditions can vary.",
      claims: [{ text: "DUMMY extracted estimate: 75%.", evidence }],
      methods: Array.from({ length: 8 }, (_, i) => ({ id: `method-${i}`, name: `DUMMY method ${i}`, evidence, parameters: [] })),
      conditions: [{ name: "DUMMY data", role: "control", state: "not_reported", value: null, evidence: [] }],
      coverage: { evidence: [evidence], exclusions: [] }, reported_results: [],
      stricter_controls: [{ name: "DUMMY control", value: true, rationale: "UI testing" }],
      missing_parameters: ["DUMMY: This plan and its results are for UI testing only."],
    };

    const bundle = { protocol: "# DUMMY: not executable", methods: "# DUMMY: not executable", fidelity: "adapted_experiment", seeds: [1, 2], limitations: [evidence.quote], config: {}, variants: [], metrics: [], assets: [] };

    let preview;

    const rows = [{ id: "claims.0.numbers", level: "ask", title: "Check the conditions", detail: "The evaluation conditions are unclear.", evidence },
      { id: "claims.0.binding", level: "ask", title: "Check the formula", detail: "DUMMY equation: $x^2$", evidence }];

    const decisions = [];
    const review = () => reviewSurface(fixtureId, 0, "a".repeat(64), rows, decisions);
    await page.route("**/api/experiment/clarify", route => {
      const { finding_id, decision, review_sha256 } = route.request().postDataJSON();
      expect(review_sha256).toBe(preview.review.digest);
      decisions.push({ finding_id, decision, review_sha256, at: new Date().toISOString() });
      preview.review = review();

      return route.fulfill({ json: { review: preview.review } });
    });
    await page.route("**/api/experiment/run?*", route => route.fulfill({ json: preview }));
    await page.evaluate(id => localStorage.setItem("adapter-experiment", id), fixtureId);

    for (const phase of ["planned", "training", "completed", "failed"]) {
      const methods = paperPlan.methods.map(method => ({ method: method.id, variant: "DUMMY", seed: 1, scores: { "DUMMY-UI-ONLY": 0 } }));

      preview = {
        id: fixtureId, status: phase, study: paperPlan, bundle, revision: 0, plan_sha256: "a".repeat(64), review: review(),
        progress: { requests_started: 11, responses_completed: 10, usage_reports: 9,
          input_tokens: 1000, output_tokens: 50, source_read: 226, source_total: 227,

          request_pending: phase === "training", last_activity_at: "2026-01-01T00:00:00.000Z" },
        result: phase === "completed" ? { measurements: methods, comparisons: [] } : null,
        events: [],
      };

      let cache = "unavailable";

      if (phase === "completed" || phase === "training") {
        preview.progress.cache_reports = 2;
        preview.progress.cache_read_tokens = phase === "completed" ? 60 : 0;
        preview.progress.cache_sample_tokens = 200;
        cache = phase === "completed" ? "30.0% · 60 / 200 input tokens across 2 / 11 requests" : "0.0% · 0 / 200 input tokens across 2 / 11 requests";
      }

      if (phase === "failed") preview.error = "DUMMY: This error is for UI testing only.";

      await page.reload();
      const picker = page.getByLabel("Study page", { exact: true });
      await page.getByText(`Prompt cache hit rate: ${cache}`, { exact: true }).waitFor();
      const stage = { planned: "Approval", training: "Run", completed: "Results", failed: "Implement" }[phase];
      expect(await page.locator('.run .workflow [aria-current="step"]').textContent()).toBe(stage);

      if (phase === "failed") expect(await page.locator('.run .workflow [role="status"]').textContent()).toContain("Stopped at step");
      await page.getByRole("button", { name: "Next page" }).click();
      await page.getByText(paperPlan.claims[0].text, { exact: true }).first().waitFor();
      await page.keyboard.press("ArrowLeft");
      await page.locator(".run").waitFor();
      expect(await picker.inputValue()).toBe("Progress");

      if (phase === "planned") {
        await picker.selectOption("Review");
        const pair = page.locator(".finding:visible .quote-pair");
        expect(await pair.locator("p").allTextContents()).toEqual([evidence.quote, paperPlan.claims[0].text]);
        expect(await pair.locator("mark").innerText()).toBe("75%");
        const bounds = () => pair.locator(":scope > div").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
        await page.locator(".review-page").evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
        const beforeHelp = await bounds();
        expect(beforeHelp[0].right).toBeLessThan(beforeHelp[1].left);
        expect(beforeHelp[0].top).toBe(beforeHelp[1].top);
        await page.getByRole("button", { name: "Ask DSH", exact: true }).click();
        expect(await bounds()).toEqual(beforeHelp);
        const questionBox = page.getByLabel("Your question");
        await questionBox.fill("DUMMY first item only");
        await page.getByRole("button", { name: "Next review item" }).click();
        expect(await questionBox.inputValue()).toBe("");
        await questionBox.fill("DUMMY second item only");
        await page.locator("#help-topic").filter({ hasText: "Check the formula" }).waitFor();
        await page.locator(".check-reason math msup").first().waitFor({ state: "attached" });
        await page.getByRole("button", { name: "Close help" }).click();
        expect(await picker.locator('option[value="Chat"]').count()).toBe(0);
        await page.getByRole("button", { name: "DSH chat", exact: true }).click();
        await page.locator("dialog:modal").waitFor();
        expect(await page.locator('#chat-workflow [aria-current="step"]').textContent()).toBe(stage);
        expect(await page.locator('#chat-workflow [role="status"]').textContent()).toContain("Step 6 of 8");
        await page.keyboard.press("PageDown");
        await page.keyboard.press("Escape");
        await page.locator("dialog").waitFor({ state: "hidden" });
        expect(await picker.inputValue()).toBe("Review");
        await page.locator(".check-reason math msup").first().waitFor({ state: "attached" });
        await page.getByRole("button", { name: "Previous review item" }).click();
        expect(await questionBox.inputValue()).toBe("DUMMY first item only");
        const approval = page.getByRole("button", { name: "Start GPU experiment with the reviewed plan", exact: true });
        expect(await approval.count()).toBe(0);
        expect(await page.getByRole("checkbox").count()).toBe(0);
        await page.setViewportSize({ width: 375, height: 812 });
        const hold = page.getByRole("button", { name: "Pause for review", exact: true });
        expect(await hold.evaluate(button => button.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
        await hold.click();
        await page.getByText("On hold", { exact: true }).waitFor();
        expect(await approval.count()).toBe(0);
        await page.getByRole("button", { name: "Exclude claims & continue", exact: true }).click();
        await page.getByText("Evidence review complete.", { exact: true }).waitFor();
        expect(await approval.isEnabled()).toBe(false);
        expect(await page.locator(".review-consent").innerText()).toContain("GPU runs have no time limit.");
        expect(await page.getByText("Time budget (seconds)", { exact: true }).count()).toBe(0);
        await page.getByRole("checkbox").check();
        expect(await approval.isEnabled()).toBe(true);
      }

      await picker.selectOption("Methods");
      expect(await page.locator("article:visible").count()).toBe(1);
      await page.getByRole("button", { name: "Next methods" }).click();
      await page.getByText("DUMMY method 1", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Home", exact: true }).click();
      expect(await picker.inputValue()).toBe("Paper");
      expect(await page.getByLabel("Paper URL", { exact: true }).isVisible()).toBe(true);
      await picker.selectOption("Methods");
      await page.getByText("DUMMY method 1", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Previous methods" }).click();
      await page.getByText("DUMMY method 0", { exact: true }).waitFor();
      await picker.selectOption("Progress");
      expect(await page.locator("progress").evaluateAll(bars => bars.map(bar => [bar.value, bar.max]))).toEqual([
        [226, 227], [10, 11], [9, 11], [1000, 1050], [50, 1050], ...(preview.progress.cache_sample_tokens ? [[preview.progress.cache_read_tokens, 200]] : []),
      ]);
      await page.getByText(`Prompt cache hit rate: ${cache}`, { exact: true }).waitFor();

      if (phase === "training") expect(await page.getByRole("button", { name: "Stop", exact: true }).isEnabled()).toBe(true);

      if (phase === "completed") await picker.selectOption("Measurements");

      if (phase === "completed") await page.getByRole("heading", { name: "Measured results", exact: true }).waitFor();

      if (phase === "failed") await page.getByText(preview.error, { exact: true }).waitFor();

      for (const width of [1440, 768, 375, 320]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        expect(await page.locator(".table-wrap").evaluateAll(wraps => wraps.filter(w => w.clientWidth).every(w => w.tabIndex === 0 && w.getAttribute("aria-label") && (innerWidth > 600 || w.scrollWidth > w.clientWidth)))).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);

        if (phase !== "completed") expect(await page.locator(".run").evaluate(section => section.scrollHeight <= section.clientHeight)).toBe(true);

        await page.screenshot({ path: resolve(evidenceDirectory, `display-fixture-${phase}-${width}.png`), fullPage: true });
      }

      await picker.selectOption("Controls");
      const columns = page.locator(".quote-pair:visible > div");
      expect(await columns.first().innerText()).toContain("No passage was cited");
      expect(await columns.last().innerText()).toContain("DUMMY data");
      expect(await columns.evaluateAll(([left, right]) => left.offsetTop === right.offsetTop && left.offsetLeft + left.offsetWidth <= right.offsetLeft)).toBe(true);
    }

    const chat = await context.newPage();
    const socket = chat.waitForEvent("websocket", ws => new URL(ws.url()).pathname === "/api/remote.mux");
    const connected = socket.then(ws => ws.waitForEvent("framereceived", { timeout: 10000 }));
    await chat.goto(new URL("/agent", local).href);
    await connected;
    await chat.locator('html[lang="en"]').waitFor({ timeout: 10000 });
    expect(failures).toEqual([]);
    await chat.goto(entry.href);
    expect((await chat.request.get(new URL("/api/experiment/runs", entry).href)).status()).toBe(200);
  } finally {
    await browser?.close();
    child.kill("SIGTERM");
    await child.exited;
    await drain;
    await writeFile(resolve(home, "startup.stderr"), await errors, { mode: 0o600 });
  }
}, 45_000);
