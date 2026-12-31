"use strict";

// Only this element owns its children. Leptos retains the unmodified text and citations.
const formulas = new Map();
let study = "";
function marked(parent, value) {
  for (const part of value.split(/(\d+(?:\.\d+)?%)/g)) {
    if (!part.endsWith("%")) parent.append(part);
    else {
      const mark = document.createElement("mark");
      mark.textContent = part;
      parent.append(mark);
    }
  }
}
function typeset(parent, tex, display, fallback) {
  const span = document.createElement("span");
  span.dataset.tex = tex;
  try {
    if (tex.length > 2048) throw new Error("oversized formula");
    katex.render(tex, span, { output: "mathml", displayMode: display, trust: false, maxExpand: 300, maxSize: 10, strict: "ignore" });
    parent.append(span);
  } catch { parent.append(fallback); }
}
function renderText(parent, text) {
  const math = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$])\$([^$\n]+?)\$(?!\d)/g;
  let start = 0;
  for (const m of text.matchAll(math)) {
    marked(parent, text.slice(start, m.index));
    typeset(parent, m[1] ?? m[2] ?? m[3] ?? m[4], !!(m[1] || m[2]), m[0]);
    start = m.index + m[0].length;
  }
  marked(parent, text.slice(start));
}
class PaperMath extends HTMLElement {
  static observedAttributes = ["data-text", "data-source"];
  connectedCallback() { this.render(); }
  attributeChangedCallback() { if (this.isConnected) this.render(); }
  render() {
    const raw = this.dataset.text ?? "";
    if (/\\[([]/u.test(raw)) {
      this.replaceChildren();
      // Drop table coordinates only outside the captured display equation.
      const equation = this.dataset.source && raw.match(/^row \d+: (?:\[\d+\]\s*\|\s*)*\[\d+\]\s*(\\\[.*?\\\])(?:\s*\|\s*\[\d+\])*\s*(\(\d+\))$/u);
      renderText(this, equation ? `${equation[1]} ${equation[2]}` : raw);
      return;
    }
    const text = /^row \d+:.*\|\s*\[\d+\]\s*\(\d+\)$/u.test(raw) && this.dataset.source
      ? raw.replace(/^row \d+: /u," ").replace(/(?:\|\s*)?\[\d+\]\s*/gu," ").trim() : raw;
    const entries = formulas.get(this.dataset.source?.replace(/^\d+:/, "")) ?? [];
    this.replaceChildren();
    let pos = 0;
    // Recover flattened MathML only within its own captured source paragraph.
    for (const [value, tex] of entries) {
      if (!/[₀-₉⁰-⁹ℝ∈∑∥×Δα-ω=+−]|\w\d/u.test(value)) continue;
      const index = text.indexOf(value, pos);
      if (index < 0) continue;
      renderText(this, text.slice(pos, index));
      typeset(this, tex, text.startsWith(value) && value.length > 12, value);
      pos = index + value.length;
    }
    renderText(this, text.slice(pos));
  }
}
customElements.define("paper-math", PaperMath);

const dialog = document.querySelector("#research-chat");
const frame = dialog.querySelector("iframe");
// DSH mounts the session asynchronously. Use its own controls once per opening,
// not CSS overrides or a permanent observer that fights manual toggles.
function collapseSidebars(doc) {
  const left = doc.querySelector("[data-sidebar-toggle]");
  const right = doc.querySelector("[data-sidebar-right-panel][data-sidebar-right-open]");
  if (left && !left.closest("[data-sidebar-collapsed]")) left.click();
  right?.querySelector("[data-sidebar-right-toggle]")?.click();
}
let mounting;
document.addEventListener("click", event => {
  if (!event.target.closest("#open-chat")) return;
  const session = document.querySelector("main[data-study]")?.dataset.study;
  if (!session) return;
  const url = `./agent?session=${encodeURIComponent(session)}`;
  dialog.showModal();
  if (frame.getAttribute("src") !== url) frame.src = url;
  else if (frame.contentDocument) collapseSidebars(frame.contentDocument);
});
dialog.querySelector("button").onclick = () => dialog.close();
dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
frame.onload = () => {
  mounting?.disconnect();
  const doc = frame.contentDocument;
  if (!doc || !frame.hasAttribute("src")) return;
  doc.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented) dialog.close();
  });
  const ready = () => {
    if (!doc.querySelector("[data-sidebar-toggle]") || !doc.querySelector("[data-sidebar-right-panel]")) return;
    mounting.disconnect();
    collapseSidebars(doc);
  };
  mounting = new MutationObserver(ready);
  mounting.observe(doc.body, {childList:true, subtree:true});
  ready();
};
const help = document.querySelector("#help");
const ask = document.querySelector("#ask");
const topic = document.querySelector("#help-topic");
const log = document.querySelector("#help-log");
const form = document.querySelector("#help-form");
const input = form.querySelector("textarea");
const conversations = new Map();
let current = "", pending;
const pages = document.querySelector("#help-pages");
let answerPage = 0;
function paginate(number = answerPage) {
  if (help.hidden || !log.clientWidth) return;
  const step = log.clientWidth + 24;
  const count = Math.max(1, Math.round((log.scrollWidth + 24) / step));
  pages.hidden = count < 2;
  answerPage = Math.max(0, Math.min(number, count - 1));
  log.scrollLeft = answerPage * step;
  pages.querySelector("output").textContent = `${answerPage + 1} / ${count}`;
  pages.firstElementChild.disabled = !answerPage;
  pages.lastElementChild.disabled = answerPage === count - 1;
}
pages.firstElementChild.onclick = () => paginate(answerPage - 1);
pages.lastElementChild.onclick = () => paginate(answerPage + 1);
new ResizeObserver(() => paginate()).observe(log);
function fitMath() {
  for (const math of document.querySelectorAll(".katex math")) {
    const width = math.closest("#help-log, p, td, blockquote")?.clientWidth;
    if (!width) continue;
    math.style.fontSize = "";
    const actual = math.getBoundingClientRect().width;
    if (actual > width) math.style.fontSize = `${parseFloat(getComputedStyle(math).fontSize) * (width-8)/actual}px`;
  }
}
window.addEventListener("resize",fitMath);
function panel(open) {
  help.hidden = !open;
  ask.hidden = open;
  ask.setAttribute("aria-expanded", String(open));
  (open ? input : ask).focus();
  fitMath();
  paginate();
}
ask.onclick = () => panel(true);
help.querySelector("button").onclick = () => panel(false);
help.onkeydown = event => {
  if (event.key === "Escape") panel(false);
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.target === input) {
    event.preventDefault();
    form.requestSubmit();
  }
};
async function loadMath(id) {
  formulas.clear();
  if (!id) return;
  const response = await fetch(`./api/experiment/formulas?id=${encodeURIComponent(id)}`);
  if (!response.ok) return;
  const rows = await response.json();
  if (study !== id) return;
  for (const [block, value, tex] of rows) {
    if (!formulas.has(block)) formulas.set(block, []);
    formulas.get(block).push([value, tex]);
  }
  for (const el of document.querySelectorAll("paper-math[data-source]")) el.render();
}
function context() {
  const main = document.querySelector("main[data-page]");
  if (!main) return;
  const {page, revision} = main.dataset;
  const section = main.querySelector(":scope > section:not([hidden]), :scope > .slide:not([hidden])");
  if (!section) {
    if (!help.hidden) panel(false);
    if (!ask.hidden) ask.hidden = true;
    return;
  }
  if (help.hidden && ask.hidden) ask.hidden = false;
  const group = section.querySelector(".adaptation > .finding");
  const position = [...(group ?? section).querySelectorAll(".pager output")].map(el => el.innerText).join(" · ");
  const title = [page, position, group?.querySelector("h3")?.textContent].filter(Boolean).join(" · ");
  const key = JSON.stringify([main.dataset.study, revision, page, group?.dataset.group,
    group?.querySelector("h3")?.dataset.finding, position]);
  if (key !== current) {
    const previous = conversations.get(current);
    if (previous) previous.draft = input.value || pending?.question || "";
    else if (current && input.value) conversations.set(current, {draft:input.value});
    pending?.abort();
    pending = undefined;
    form.querySelector("button").disabled = false;
    const saved = conversations.get(key);
    pages.hidden = true;
    answerPage = 0;
    input.value = saved?.draft ?? "";
    current = key;
    topic.textContent = title;
    if (saved?.nodes) { log.replaceChildren(...saved.nodes); paginate(); }
    else log.textContent = group ? "Ask what the paper supports, why this was flagged, or what happens if you continue." : "Ask about the current page. DSH can explain it, but cannot approve or run anything here.";
  }
  if (study !== main.dataset.study) {
    if (dialog.open) dialog.close();
    frame.removeAttribute("src");
    study = main.dataset.study;
    loadMath(study).catch(() => {});
  }
  return {title, section, group};
}
// Refresh only on page/item changes; never send questions on navigation.
new MutationObserver(records => {
  if (records.some(r => !help.contains(r.target))) { context(); fitMath(); }
}).observe(document.body, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:["data-page","data-study","data-revision","hidden","open","data-finding"]});
context();
form.onsubmit = async event => {
  event.preventDefault();
  const view = context();
  const question = input.value.trim();
  if (!view || !question || pending) return;
  const target = view.group ?? view.section;
  const details = view.group ? [...target.querySelectorAll("paper-math")].map(el => ({text:el.dataset.text, source:el.dataset.source, latex:[...el.querySelectorAll("[data-tex]")].map(x=>x.dataset.tex)})) : [];
  const screen = details.length ? {reason:details[0], paper:details[1], extraction:details[2], scope:target.querySelector(".decision-scope")?.textContent} : view.section.innerText;
  const controller = new AbortController();
  const chat = conversations.get(current) ?? {};
  conversations.set(current, chat);
  controller.question = question;
  pending = controller;
  form.querySelector("button").disabled = true;
  input.value = "";
  pages.hidden = true;
  log.replaceChildren();
  const user = document.createElement("p"), reply = document.createElement("p");
  user.className = "user-question";
  user.textContent = question;
  reply.textContent = "DSH is reading this item…";
  log.append(user,reply);
  paginate(0);
  try {
    const response = await fetch("./api/experiment/help", {method:"POST", signal:controller.signal, headers:{"Content-Type":"application/json"},
      body:JSON.stringify({question, context:JSON.stringify({page:view.title,screen}).slice(0,6000), scope:current, fork:chat.fork})});
    const data = await response.json();
    if (controller !== pending) return;
    if (response.status === 409) delete chat.fork;
    if (!response.ok || !data.fork) throw new Error(data.error);
    chat.fork = data.fork;
    chat.nodes = [user, reply];
    reply.replaceChildren();
    for (const part of data.answer.split(/(\*\*[^*]+\*\*)/g)) {
      if (part.startsWith("**") && part.endsWith("**")) {
        const strong = document.createElement("strong");
        renderText(strong,part.slice(2,-2));
        reply.append(strong);
      } else renderText(reply,part);
    }
  } catch {
    if (controller !== pending) return;
    reply.textContent = "DSH couldn’t answer. Check the connection and try again.";
    if (!input.value) input.value = question;
  } finally {
    if (controller === pending) {
      pending = undefined;
      form.querySelector("button").disabled = false;
      fitMath();
      paginate(0);
    }
  }
};