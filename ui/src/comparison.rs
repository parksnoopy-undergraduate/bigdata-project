use leptos::prelude::*;
use serde_json::{Value, json};
use wasm_bindgen_futures::spawn_local;

use crate::api;

const NUMERIC: &str = "numeric.sort/v1";
const TEXT: &str = "text.unique_tokens/v1";

fn label(profile: &str) -> &'static str {
    match profile {
        NUMERIC => "Sort numbers",
        TEXT => "Extract unique words",
        _ => "Unsupported task",
    }
}
fn status_label(status: &str) -> &str {
    match status {
        "Cancelled" => "Stopped",
        "Blocked" => "Run limit reached",
        "No comparison" => "No comparison results",
        _ => status,
    }
}
fn hash_profile() -> String {
    let hash = web_sys::window()
        .and_then(|w| w.location().hash().ok())
        .unwrap_or_default();
    hash.strip_prefix("#/").unwrap_or("").to_string()
}
fn valid_session(id: &str) -> bool {
    let Some(uuid) = id.strip_prefix("session-") else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_uppercase()
            }
        })
}
fn encoded(s: &str) -> String {
    js_sys::encode_uri_component(s).into()
}

#[derive(Clone, Copy)]
struct State {
    profile: RwSignal<String>,
    mode: RwSignal<String>,
    session: RwSignal<Option<String>>,
    snapshot: RwSignal<Option<Value>>,
    error: RwSignal<String>,
    export_error: RwSignal<String>,
    submitting: RwSignal<bool>,
    stopping: RwSignal<bool>,
    exporting: RwSignal<bool>,
    restoring: RwSignal<bool>,
    loading: RwSignal<bool>,
    generation: RwSignal<u64>,
}
impl State {
    fn running(self) -> bool {
        self.submitting.get()
            || self
                .snapshot
                .get()
                .as_ref()
                .and_then(|v| v["status"].as_str())
                == Some("Running")
    }
    fn refresh(self) {
        let Some(session) = self.session.get_untracked() else {
            self.restoring.set(false);
            return;
        };
        if self.loading.get_untracked() {
            return;
        }
        self.loading.set(true);
        let generation = self.generation.get_untracked();
        spawn_local(async move {
            let result = api::request(
                "GET",
                &format!("./api/research/project?session={}", encoded(&session)),
                None,
            )
            .await;
            if self.generation.try_get_untracked() != Some(generation) {
                return;
            }
            self.loading.set(false);
            match result {
                Ok(value) => {
                    if value["task"]["profile"].as_str()
                        != Some(self.profile.get_untracked().as_str())
                    {
                        self.error.set(
                            "This run belongs to a different task. Select the task again.".into(),
                        );
                    } else {
                        if self.snapshot.get_untracked().is_none()
                            && let Some(mode) = value["task"]["mode"].as_str()
                        {
                            self.mode.set(mode.to_string());
                        }
                        self.snapshot.set(Some(value));
                        self.error.set(String::new());
                    }
                }
                Err(error) => self.error.set(error),
            }
            self.restoring.set(false);
        });
    }
    fn restore(self, profile: String) {
        self.generation.update(|n| *n += 1);
        self.profile.set(profile.clone());
        self.snapshot.set(None);
        self.session.set(None);
        self.error.set(String::new());
        self.export_error.set(String::new());
        self.loading.set(false);
        self.submitting.set(false);
        self.stopping.set(false);
        self.exporting.set(false);
        self.restoring.set(true);
        if profile == NUMERIC || profile == TEXT {
            self.session
                .set(api::stored(&format!("research-session:{profile}")));
        }
        self.refresh();
    }
    fn start(self) {
        let profile = self.profile.get_untracked();
        if (profile != NUMERIC && profile != TEXT)
            || self.running()
            || self.restoring.get_untracked()
            || self.exporting.get_untracked()
        {
            return;
        }
        self.generation.update(|n| *n += 1);
        let generation = self.generation.get_untracked();
        let mode = self.mode.get_untracked();
        self.loading.set(false);
        self.submitting.set(true);
        self.snapshot.set(None);
        self.session.set(None);
        self.error.set(String::new());
        self.export_error.set(String::new());
        spawn_local(async move {
            let result = api::request(
                "POST",
                "./api/research/run",
                Some(json!({"profile": profile, "mode": mode})),
            )
            .await;
            if self.generation.try_get_untracked() != Some(generation) {
                return;
            }
            self.submitting.set(false);
            match result {
                Ok(value) => {
                    if let Some(session) = value["session_id"].as_str().filter(|s| valid_session(s))
                    {
                        self.session.set(Some(session.into()));
                        if api::remember(&format!("research-session:{profile}"), session).is_err() {
                            self.export_error.set("Could not save this chat in your browser. Save the results to a file before leaving the page.".into());
                        }
                        self.refresh();
                    } else {
                        self.error
                            .set("Could not confirm that the comparison chat started.".into());
                    }
                }
                Err(error) => self.error.set(error),
            }
        });
    }
    fn stop(self) {
        let Some(session) = self.session.get_untracked() else {
            return;
        };
        if self.stopping.get_untracked() {
            return;
        }
        self.stopping.set(true);
        let generation = self.generation.get_untracked();
        spawn_local(async move {
            let result = api::request(
                "POST",
                "./api/research/stop",
                Some(json!({"session": session})),
            )
            .await;
            if self.generation.try_get_untracked() != Some(generation) {
                return;
            }
            self.stopping.set(false);
            if result.is_err() {
                self.error.set("Could not confirm whether the run stopped. Refresh the run status before starting another run.".into());
            } else {
                self.refresh();
            }
        });
    }
    fn notebook(self, portable: bool) {
        let Some(session) = self.session.get_untracked() else {
            return;
        };
        if self.exporting.get_untracked() {
            return;
        }
        self.exporting.set(true);
        self.export_error.set(String::new());
        let generation = self.generation.get_untracked();
        spawn_local(async move {
            let path = format!(
                "./api/research/notebook?session={}&portable={}",
                encoded(&session),
                if portable { 1 } else { 0 }
            );
            let result = api::request("GET", &path, None).await;
            if self.generation.try_get_untracked() != Some(generation) {
                return;
            }
            self.exporting.set(false);
            let name = if portable {
                "comparison-jupyter.ipynb"
            } else {
                "comparison.ipynb"
            };
            if let Err(error) = result.and_then(|v| api::download(name, &api::pretty(&v))) {
                self.export_error
                    .set(format!("Could not create the notebook. {error}"));
            }
        });
    }
}

pub fn comparison() -> impl IntoView {
    let guide_open = RwSignal::new(false);
    let state = State {
        profile: RwSignal::new(String::new()),
        mode: RwSignal::new("fixture".into()),
        session: RwSignal::new(None),
        snapshot: RwSignal::new(None),
        error: RwSignal::new(String::new()),
        export_error: RwSignal::new(String::new()),
        submitting: RwSignal::new(false),
        stopping: RwSignal::new(false),
        exporting: RwSignal::new(false),
        restoring: RwSignal::new(true),
        loading: RwSignal::new(false),
        generation: RwSignal::new(0),
    };
    state.restore(hash_profile());
    let timer = gloo_timers::callback::Interval::new(750, move || {
        let profile = hash_profile();
        if profile != state.profile.get_untracked()
            && profile != "docs"
            && profile != "research"
            && !profile.is_empty()
        {
            state.restore(profile);
        } else if state.error.get_untracked().is_empty()
            && state.session.get_untracked().is_some()
            && state
                .snapshot
                .get_untracked()
                .as_ref()
                .is_none_or(|v| v["status"] == "Running" || v["task"]["mode"] == "agent")
        {
            state.refresh();
        }
    });
    let timer = StoredValue::new_local(Some(timer));
    on_cleanup(move || {
        state.generation.update(|n| *n += 1);
        timer.update_value(|timer| drop(timer.take()));
    });
    let conversation = Memo::new(move |_| {
        let snapshot = state.snapshot.get()?;
        if snapshot["task"]["mode"] != "agent" {
            return None;
        }
        state.session.get()
    });
    let logs_snapshot = Memo::new(move |_| {
        state
            .snapshot
            .get()
            .map(|snapshot| (snapshot["logs"].clone(), snapshot["status"].clone()))
    });
    let comparison_record = Memo::new(move |_| {
        state
            .snapshot
            .get()
            .and_then(|v| v.get("comparison").filter(|v| !v.is_null()).cloned())
    });
    view! {
      <main>
        <div class="intro"><p class="eyebrow">"Built-in examples"</p><h1 id="workspace-title" tabindex="-1">"Compare two methods"</h1><p>"Choose a task and a run mode, then review and save the results. These examples do not reproduce experiments from a paper."</p></div>
        <section class="controls" aria-label="Run settings">
          <div><label for="profile">"Comparison task"</label><select id="profile" aria-label="Comparison task" prop:value=move || state.profile.get() disabled=move || state.running() on:change=move |ev| { let profile = event_target_value(&ev); if let Some(w) = web_sys::window() { let _ = w.location().set_hash(&format!("/{profile}")); } state.restore(profile); }>
            <option value="" disabled>"Unsupported task"</option><option value=NUMERIC>"Sort numbers"</option><option value=TEXT>"Extract unique words"</option>
          </select></div>
          <div><label for="execution">"Run mode"</label><select id="execution" aria-label="Run mode" prop:value=move || state.mode.get() disabled=move || state.running() on:change=move |ev| state.mode.set(event_target_value(&ev))><option value="fixture">"Compare without AI"</option><option value="agent">"Compare with AI"</option></select></div>
          <div class="actions"><button class="primary" on:click=move |_| state.start() disabled=move || state.running() || state.restoring.get() || state.exporting.get() || ![NUMERIC,TEXT].contains(&state.profile.get().as_str())>{move || if state.mode.get() == "agent" { "Run comparison with AI" } else { "Run comparison" }}</button><button on:click=move |_| state.stop() disabled=move || !state.running() || state.submitting.get() || state.stopping.get()>"Stop"</button></div>
          <p class="status" role="status" aria-live="polite">{move || { let value = if state.submitting.get() { "Starting".to_string() } else { state.snapshot.get().and_then(|v| v["status"].as_str().map(str::to_string)).unwrap_or_else(|| "Ready".into()) }; status_label(&value).to_string() }}</p>
        </section>
        {move || if ![NUMERIC,TEXT].contains(&state.profile.get().as_str()) { Some(view!{<p role="alert">"Unsupported task. Choose a built-in task."</p>}) } else { None }}
        {move || if state.error.get().is_empty() { None } else { Some(view!{<div><p class="error" role="alert">{move || state.error.get()}</p>{move || state.session.get().map(|_| view!{<button on:click=move |_| state.refresh()>"Refresh run status"</button>})}</div>}) }}
        {move || logs_snapshot.get().map(|(logs, status)| {
            let logs = logs.as_array().cloned().unwrap_or_default();
            let status = status_label(status.as_str().unwrap_or("")).to_string();
            view!{<details class="logs"><summary>"Run history"</summary><ol>{logs.into_iter().map(|v| view!{<li>{v.as_str().unwrap_or("").to_string()}</li>}).collect_view()}<li>{status}</li></ol></details>}
        })}
        {move || conversation.get().map(|session| {
            let url = format!("./agent?session={}", encoded(&session));
            view!{<details class="conversation" open><summary>"Chat with AI"</summary><a href=url.clone() target="_blank" rel="noopener noreferrer">"Open chat in a new tab"</a><p class="conversation-help">"Ask a question or give further instructions below. For example, “How do the two methods differ, and what are the limits of these results?” Press Enter to send or Shift+Enter for a new line."</p><iframe title="DSH chat" src=url referrerpolicy="no-referrer"></iframe></details>}
        })}
        {move || {
            let record = comparison_record.get();
            if let Some(record) = record {
                let profile = state.profile.get();
                let python = record["observed"]["runtime"]["python"].as_str().unwrap_or("").to_string();
                let runs = record["observed"]["runs"].as_array().cloned().unwrap_or_default();
                let code = format!("import json\nfrom bigdata_project.core.comparison import run_comparison\nresult = run_comparison(\"{}\")\nprint(json.dumps(result, indent=2))", profile);
                let output = api::pretty(&record["observed"]);
                let download_record = record.clone();
                view!{<article class="notebook" aria-label="Comparison notebook" data-hx-disable="">
                  <section class="cell"><div class="cell-heading"><span class="cell-index" aria-hidden="true">"01"</span><h2>"Comparison results"</h2></div><p>{format!("{} · Python {}", label(&profile), python)}</p>
                    <div class="table-scroll"><table><thead><tr><th scope="col">"Method"</th><th scope="col">"Cases evaluated"</th><th scope="col">"Exact match rate"</th></tr></thead><tbody>{runs.into_iter().map(|run| { let name = run["method_id"].as_str().unwrap_or("").to_string(); let count = run["case_count"].to_string(); let metric = run["metrics"]["exact_case_fraction/v1"].as_f64().map(|v| format!("{v:.3}")).unwrap_or_default(); view!{<tr><th scope="row">{name}</th><td>{count}</td><td>{metric}</td></tr>} }).collect_view()}</tbody></table></div><p class="note">"These scores apply only to the cases evaluated in this run."</p>{(profile == TEXT).then(|| view!{<p class="note">"The two word extraction methods handle punctuation differently."</p>})}
                  </section>
                  <section class="cell"><div class="cell-heading"><span class="cell-index" aria-hidden="true">"02"</span><h2>"Rerun in Python"</h2></div><pre><code>{code}</code></pre></section>
                  <section class="cell"><div class="cell-heading"><span class="cell-index" aria-hidden="true">"03"</span><h2>"Observed output"</h2></div><details><summary>"Outputs by case, metrics and timing"</summary><pre>{output}</pre></details><p class="note">"Timings cover only the function calls, not Python startup. This is not a controlled benchmark."</p></section>
                  <footer class="exports"><button on:click=move |_| state.notebook(false) disabled=move || state.exporting.get()>"Save notebook"</button><button on:click=move |_| state.notebook(true) disabled=move || state.exporting.get()>{move || if state.exporting.get() { "Preparing notebook…" } else { "Save notebook for Jupyter" }}</button><button on:click=move |_| { if let Err(error) = api::download("comparison.json", &api::pretty(&download_record)) { state.export_error.set(error); } } disabled=move || state.exporting.get()>"Save run history as JSON"</button></footer>
                  {move || if state.export_error.get().is_empty() { None } else { Some(view!{<p class="export-error" role="alert">{move || state.export_error.get()}</p>}) }}<details class="logs"><summary>"Open in Jupyter online"</summary>{crate::docs::jupyter_help()}</details>
                </article>}.into_any()
            } else { view!{<section class="empty" aria-label="Before you run a comparison"><h2>"Comparison results will appear here."</h2><p>"Run a task to see the code, outputs for each case and measured results."</p></section>}.into_any() }
        }}
        <p class="boundary">"You can’t run newly generated AI code here yet."</p>
        <aside class="guide"><a href="#guide-content" aria-expanded=move || guide_open.get().to_string() on:click=move |event| { event.prevent_default(); guide_open.update(|open| *open = !*open); }>"How to read the results"</a>
          <Show when=move || guide_open.get()><div id="guide-content"><h2>"How to read the example results"</h2>{crate::docs::example_results()}</div></Show>
        </aside>
      </main>
    }
}
