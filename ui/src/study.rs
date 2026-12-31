use crate::transport::{remember, request, stored};
use leptos::portal::Portal;
use leptos::prelude::*;
use serde_json::{Value, json};
use wasm_bindgen_futures::spawn_local;

mod review;

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_string()
}
fn items(value: &Value) -> Vec<Value> {
    value.as_array().cloned().unwrap_or_default()
}
fn display(value: &Value) -> String {
    match value {
        Value::Null => "—".into(),
        Value::String(s) => s.clone(),
        _ => value.to_string(),
    }
}
fn bar(label: &'static str, value: &Value, total: &Value) -> impl IntoView + use<> {
    let numbers = if total.as_u64() == Some(0) {
        "—".to_owned()
    } else {
        format!("{} / {}", display(value), display(total))
    };
    let ratio = value
        .as_u64()
        .zip(total.as_u64())
        .filter(|(_, max)| *max > 0);
    view! {<div class="measure"><span>{label}</span><strong>{numbers}</strong>
    {ratio.map(|(n,max)|view!{<progress aria-label=label value=n max=max></progress>})}</div>}
}
fn cache_usage(progress: &Value) -> String {
    let total = progress["cache_sample_tokens"].as_u64().unwrap_or_default();
    let Some(read) = progress["cache_read_tokens"].as_u64().filter(|_| total > 0) else {
        return "Prompt cache hit rate: unavailable".into();
    };
    let rate = 100.0 * read as f64 / total as f64;
    format!(
        "Prompt cache hit rate: {rate:.1}% · {read} / {total} input tokens across {} / {} requests",
        display(&progress["cache_reports"]),
        display(&progress["requests_started"])
    )
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Read,
    Extract,
    Verify,
    Implement,
    Audit,
    Approval,
    Run,
    Results,
}

const STAGES: [&str; 8] = [
    "Read",
    "Extract",
    "Verify",
    "Implement",
    "Audit",
    "Approval",
    "Run",
    "Results",
];

fn workflow_stage(value: &Value) -> Option<(Stage, bool)> {
    let status = value["status"].as_str()?;
    let stopped = matches!(status, "failed" | "cancelled" | "interrupted");
    let role = value["events"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take_while(|e| !matches!(e["kind"].as_str(), Some("planning_started" | "plan")))
        .find(|e| e["kind"] == "model_request")
        .and_then(|e| e["role"].as_str());
    let progress = &value["progress"];
    let read = progress["source_total"].as_u64().is_some_and(|n| n > 0)
        && progress["source_read"] == progress["source_total"];
    let approved = value["artifacts"]
        .as_array()
        .is_some_and(|files| files.iter().any(|file| file == "approval.json"));
    let stage = match status {
        "completed" => Stage::Results,
        "training" => Stage::Run,
        "planned" => Stage::Approval,
        _ if stopped && approved => Stage::Run,
        _ if role == Some("auditor") => Stage::Audit,
        "implementing" | "repairing" => Stage::Implement,
        _ if value["study"].is_object() => Stage::Implement,
        _ if matches!(role, Some("reader" | "reviewer")) => Stage::Verify,
        _ if read => Stage::Extract,
        _ => Stage::Read,
    };
    Some((stage, stopped))
}

fn workflow(stage: Memo<Option<(Stage, bool)>>) -> impl IntoView {
    move || {
        stage.get().map(|(step, stopped)| {
            let current = step as usize;
            let prefix = if stopped { "Stopped at step" } else { "Step" };
            view! {
                <div class="workflow">
                    <span role="status">{format!("{prefix} {} of {} ", current + 1, STAGES.len())}
                        <strong>{STAGES[current]}</strong>
                    </span>
                    <ol aria-label="Study workflow">{STAGES.iter().enumerate().map(|(i, label)| view! {
                        <li class:past=(i < current) aria-current=(i == current).then_some("step")>
                            <span>{*label}</span>
                        </li>
                    }).collect_view()}</ol>
                </div>
            }
        })
    }
}

fn status(value: &Value) -> &'static str {
    match value["status"].as_str().unwrap_or_default() {
        "extracting" => "Extracting methods and conditions from the paper",
        "implementing" => "Writing experiment code and defining evaluation criteria",
        "planned" => "Experiment plan ready for review and approval",
        "training" => "Running the approved comparison on the GPU",
        "repairing" => "DSH is analyzing the failure and proposing a new implementation",
        "completed" => "Comparison complete",
        "failed" => "Run failed",
        "cancelled" => "Stopped",
        "interrupted" => "Run interrupted when the app closed",
        _ => "Start with a paper",
    }
}
fn evidence(value: &Value) -> impl IntoView + use<> {
    let id = text(value, "source_id");
    let quote = text(value, "quote");
    view! {<details><summary>"View source excerpt"</summary><blockquote><paper-math data-source=id.clone() data-text=quote></paper-math><footer>{id}</footer></blockquote></details>}
}
fn paged(
    rows: Vec<Value>,
    label: &'static str,
    size: usize,
) -> (
    impl IntoView + use<>,
    impl Fn() -> Vec<Value> + Clone + Send + Sync + 'static,
) {
    let pages = rows.len().div_ceil(size);
    let position = RwSignal::new(0usize);
    let controls = (pages > 1).then(move || view!{
        <div class="pager" role="group" aria-label=label>
            <button aria-label=format!("Previous {label}") disabled=move||position.get()==0 on:click=move |_|position.update(|i|*i=i.saturating_sub(1))>"‹"</button>
            <output>{move||format!("{label} {} / {pages}",position.get()+1)}</output>
            <button aria-label=format!("Next {label}") disabled=move||position.get()+1==pages on:click=move |_|position.update(|i|*i=(*i+1).min(pages-1))>"›"</button>
        </div>
    });
    (controls, move || {
        rows.iter()
            .skip(position.get() * size)
            .take(size)
            .cloned()
            .collect()
    })
}
fn pair<T: IntoView + 'static>(source: &Value, extraction: T) -> impl IntoView + use<T> {
    let (pager, quotes) = paged(
        if source.is_array() {
            items(source)
        } else {
            vec![source.clone()]
        },
        "sources",
        1,
    );
    view! {
        <div class="quote-pair">
            <div>{pager}{move || {
                let quote = quotes().pop().unwrap_or_default();
                view! {
                    <h4>"Original paper"<small>{text(&quote,"source_id")}</small></h4>
                    <p><paper-math data-source=text(&quote,"source_id") data-text=quote["quote"].as_str().unwrap_or("No passage was cited for this item.").to_owned()></paper-math></p>
                }
            }}</div>
            <div><h4>"DSH extraction"</h4>{extraction}</div>
        </div>
    }
}
fn conditions(value: &Value) -> impl IntoView + use<> {
    let (pager, rows) = paged(items(value), "conditions", 1);
    view! {
        {pager}{move||rows().into_iter().map(|row|pair(&row["evidence"],view!{
            <h3>{text(&row,"name")}</h3>
            <p><paper-math data-text=display(&row["value"])></paper-math></p>
            <small>{format!("{} · {}",text(&row,"role"),text(&row,"state"))}</small>
        })).collect_view()}
    }
}
async fn refresh(id: RwSignal<String>, state: RwSignal<Value>, error: RwSignal<String>) {
    let current = id.get_untracked();
    if current.is_empty() {
        return;
    }
    match request("GET", &format!("./api/experiment/run?id={current}"), None).await {
        Ok(value) => {
            if id.get_untracked() == current {
                state.set(value);
            }
        }
        Err(e) => error.set(e),
    }
}

pub fn study() -> impl IntoView {
    let url = RwSignal::new(String::new());
    let id = RwSignal::new(stored());
    let state = RwSignal::new(Value::Null);
    let error = RwSignal::new(String::new());
    let busy = RwSignal::new(false);
    let history = RwSignal::new(Vec::<Value>::new());
    let reviewed = RwSignal::new(false);
    let running = move || {
        matches!(
            state.get()["status"].as_str(),
            Some("extracting" | "implementing" | "training" | "repairing")
        )
    };
    let run_key = Memo::new(move |_| state.with(|v| (text(v, "id"), text(v, "status"))));
    Effect::new(move |_| {
        let key = run_key.get();
        spawn_local(async move {
            if let Ok(value) = request("GET", "./api/experiment/runs", None).await
                && run_key.get_untracked() == key
            {
                history.set(items(&value));
            }
        });
    });
    spawn_local(refresh(id, state, error));
    let timer = gloo_timers::callback::Interval::new(2000, move || {
        if running() {
            spawn_local(refresh(id, state, error));
        }
    });
    let _timer = StoredValue::new_local(timer);
    let page = RwSignal::new(if id.get_untracked().is_empty() {
        "Paper"
    } else {
        "Progress"
    });
    let pages = Memo::new(move |_| {
        let mut names = vec!["Paper"];
        let current = id.get();
        if !current.is_empty() {
            names.push("Progress");
            state.with(|v| {
                if v["study"].is_object() {
                    names.extend(["Claims", "Methods", "Controls", "Reported results"]);
                }
                if v["bundle"].is_object() {
                    names.extend(["Experiment", "Review"]);
                }
                if v["result"].is_object() {
                    names.push("Measurements");
                }
                if v["bundle"].is_object()
                    && !running()
                    && history.with(|runs| {
                        runs.iter()
                            .any(|s| s["id"] != current && s["comparable"] == true)
                    })
                {
                    names.push("Compare");
                }
            });
            names.push("Records");
        }
        names
    });
    let index = Memo::new(move |_| {
        pages.with(|names| {
            names
                .iter()
                .position(|s| *s == page.get())
                .unwrap_or_default()
        })
    });
    let active = move || pages.with(|names| names[index.get()]);
    let turn = move |forward: bool| {
        let i = index.get_untracked();
        let next = if forward { i + 1 } else { i.saturating_sub(1) };
        if let Some(name) = pages.with_untracked(|names| names.get(next).copied()) {
            page.set(name);
        }
    };
    let keys = window_event_listener(leptos::ev::keydown, move |e| {
        if e.alt_key() || e.ctrl_key() || e.meta_key() || e.shift_key() || e.default_prevented() {
            return;
        }
        if document().active_element().is_some_and(|el| {
            el.closest(
                "dialog, #help, input, textarea, select, [contenteditable], .table-wrap, pre",
            )
            .ok()
            .flatten()
            .is_some()
        }) {
            return;
        }
        match e.key().as_str() {
            "ArrowLeft" | "PageUp" => turn(false),
            "ArrowRight" | "PageDown" => turn(true),
            _ => return,
        }
        e.prevent_default();
    });
    on_cleanup(move || keys.remove());
    let start = move |resume: bool| {
        if busy.get_untracked() || running() {
            return;
        }
        busy.set(true);
        error.set(String::new());
        reviewed.set(false);
        spawn_local(async move {
            match request(
                "POST",
                if resume { "./api/experiment/resume" } else { "./api/experiment/start" },
                Some(if resume { json!({"id":id.get_untracked(), "requests":state.get_untracked()["progress"]["requests_started"]}) } else {json!({"paper_url":url.get_untracked()})}),
            )
            .await
            {
                Ok(value) => {
                    let next = text(&value, "id");
                    remember(&next);
                    id.set(next);
                    page.set("Progress");

                    state.set(Value::Null);
                    refresh(id, state, error).await;
                }
                Err(e) => error.set(e),
            }
            busy.set(false);
        });
    };
    let submit = move |decision: Option<(String, &'static str)>| {
        let snapshot = state.get_untracked();
        if busy.get_untracked() || snapshot["status"] != "planned" {
            return;
        }
        let mut body = json!({
            "id":id.get_untracked(), "revision":snapshot["revision"],
            "plan_sha256":snapshot["plan_sha256"], "review_sha256":snapshot["review"]["digest"]
        });
        let endpoint = if let Some((finding, choice)) = &decision {
            body["finding_id"] = json!(finding);
            body["decision"] = json!(choice);
            "./api/experiment/clarify"
        } else {
            if !reviewed.get_untracked() || !review::ready(&snapshot) {
                return;
            }
            "./api/experiment/train"
        };
        busy.set(true);
        error.set(String::new());
        reviewed.set(false);
        spawn_local(async move {
            if let Err(e) = request("POST", endpoint, Some(body)).await {
                error.set(e);
            } else if decision.is_none() {
                page.set("Progress");
            }
            refresh(id, state, error).await;
            busy.set(false);
        });
    };
    let stop = move |_| {
        if busy.get_untracked() {
            return;
        }
        busy.set(true);
        spawn_local(async move {
            match request(
                "POST",
                "./api/experiment/stop",
                Some(json!({"id":id.get_untracked()})),
            )
            .await
            {
                Ok(_) => refresh(id, state, error).await,
                Err(e) => error.set(e),
            }
            busy.set(false);
        });
    };
    let saved_plan = Memo::new(move |_| state.with(|v| v["study"].clone()));
    let stage = Memo::new(move |_| state.with(workflow_stage));
    view! {
        {document().get_element_by_id("chat-workflow").map(|mount| view! {
            <Portal mount=mount>{workflow(stage)}</Portal>
        })}
        <header><div class="study-title">
            <button type="button" aria-label="Home" title="Home — Paper input" on:click=move |_|page.set("Paper")>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 10 12 2.5 21 10v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z"/>
                </svg>
            </button>
            <strong>"Paper comparisons"</strong>
        </div>
        <nav aria-label="Study pages">
        <button aria-label="Previous page" disabled=move|| index.get()==0 on:click=move |_|turn(false)>"←"</button>
        <select aria-label="Study page" on:change=move|e|{
            let chosen=event_target_value(&e);
            if let Some(name)=pages.get_untracked().into_iter().find(|s|*s==chosen){page.set(name);}
        }>{move||pages.get().into_iter().map(|name| view!{<option value=name prop:selected=move||active()==name>{name}</option>}).collect_view()}</select>
        <output aria-live="polite">{move||format!("{} / {}", index.get()+1,pages.with(Vec::len))}</output>
        <button aria-label="Next page" disabled=move||index.get()+1==pages.with(Vec::len) on:click=move |_|turn(true)>"→"</button>
        </nav></header>
        <main data-study=move||id.get() data-page=active data-revision=move||display(&state.get()["revision"])>
        <p id="paper-error" class="error" role="alert">{move||error.get()}</p>
        <div class="slide" hidden=move||active()!="Paper">
        <section class="intro"><p class="eyebrow">"PAPER → METHODS → CONTROLS → EXPERIMENT"</p>
        <h1>"Start a comparison experiment from a paper"</h1>
        <p>"DSH extracts the methods, settings, and results reported in the paper and sets up an experiment to compare the original conditions with stricter controls."</p>
        <form on:submit=move|e|{e.prevent_default();start(false)}><label for="paper-url">"Paper URL"</label><div class="input-row">
        <input id="paper-url" type="url" required prop:value=move||url.get() on:input=move|e|url.set(event_target_value(&e)) disabled=move||busy.get()||running() aria-describedby="paper-help paper-error" aria-invalid=move||!error.get().is_empty()/>
        <button class="primary" type="submit" disabled=move||busy.get()||running()>"Extract plan from paper"</button></div></form>
        <p id="paper-help" class="muted">"Enter a public URL for the full paper in HTML. You’re not limited to a preset list of papers or methods. This form doesn’t yet support papers available only as PDFs or scans."</p></section>
        <Show when=move||!history.get().is_empty()><section><label for="history">"Previous studies"</label><select id="history" prop:value=move||id.get() disabled=move||busy.get()||running() on:change=move|e|{let next=event_target_value(&e);remember(&next);page.set(if next.is_empty(){"Paper"}else{"Progress"});id.set(next);reviewed.set(false);error.set(String::new());state.set(Value::Null);spawn_local(refresh(id,state,error));}><option value="">"Select a study"</option>{move||history.get().into_iter().map(|v|{let label=format!("{} · {} · {}",text(&v,"status"),text(&v,"created").replace("T"," ").replace(".000Z","Z"),text(&v,"title"));view!{<option value=text(&v,"id") prop:selected=move||id.get()==text(&v,"id")>{label}</option>}}).collect_view()}</select></section></Show>
        </div>
        <section hidden=move||active()!="Progress" class="run" aria-live="polite"><div class="section-heading"><h2>{move||status(&state.get())}</h2>
        <div class="actions"><Show when=move||state.with(|v|v["can_resume"]==true)><button class="primary" disabled=move||busy.get() on:click=move |_|start(true)>"Resume planning"</button></Show><Show when=running><button class="danger" on:click=stop disabled=move||busy.get()>"Stop"</button></Show>
        </div></div>
        {workflow(stage)}
        <Show when=move||state.with(|v|v["status"]=="planned")><button class="primary" on:click=move |_|page.set("Review")>"Review evidence"</button></Show>
        {move||state.with(|v|(v["status"]!="cancelled").then(||v["error"].as_str().map(|e|view!{<p class="error">{e.to_string()}</p>})))}
        {move||{
            let progress=state.get()["progress"].clone();
            (!progress.is_null()).then(||view!{
                <div class="metrics">
                {bar("Source blocks read",&progress["source_read"],&progress["source_total"])}
                {bar("Responses / requests",&progress["responses_completed"],&progress["requests_started"])}
                {bar("Usage reports",&progress["usage_reports"],&progress["requests_started"])}
                </div>
                <div class="tokens"><h3>"Reported tokens"</h3>
                {let total=json!(progress["input_tokens"].as_u64().unwrap_or_default().saturating_add(progress["output_tokens"].as_u64().unwrap_or_default()));
                 view!{<div class="metrics">{bar("Input",&progress["input_tokens"],&total)}{bar("Output",&progress["output_tokens"],&total)}
                 {progress["cache_sample_tokens"].as_u64().filter(|n|*n>0).map(|_|bar("Cache reads",&progress["cache_read_tokens"],&progress["cache_sample_tokens"]))}</div>}}
                <p>{cache_usage(&progress)}</p></div>
                <p class="muted">{format!("{} · Last activity: {}",progress["retry_message"].as_str().unwrap_or(if progress["request_pending"].as_bool()==Some(true){"Receiving model response"}else{"No model response pending"}),text(&progress,"last_activity_at"))}</p>
                <p class="muted">"Totals may exclude unreported usage and tokens from canceled requests. These counts do not reflect billing charges."</p>
            })
        }}
        <details><summary>"Planning history"</summary>{move||items(&state.get()["events"]).into_iter().filter(|e|matches!(e["kind"].as_str(),Some("diagnosis"|"implementation"|"plan"|"planning_retry"))).map(|e|view!{<p>{text(&e,"message")}</p>}).collect_view()}</details>
        </section>

        {move||{
            let plan=saved_plan.get();
            let (claim_controls,claims)=paged(items(&plan["claims"]),"claims",1);
            let (method_controls,methods)=paged(items(&plan["methods"]),"methods",1);
            (!plan.is_null()).then(||view!{
                <section hidden=move||active()!="Claims"><h2>"Extracted claims"</h2><details><summary>"Paper title and research question"</summary><h3>{text(&plan,"title")}</h3><p><paper-math data-text=text(&plan,"question")></paper-math></p></details>
                <p class="muted">"These are candidate claims extracted from the paper. Don’t treat exploratory settings or unverified figures as established findings from the paper."</p>{claim_controls}{move||claims().into_iter().map(|c|view!{{pair(&c["evidence"],view!{<p><paper-math data-text=text(&c,"text")></paper-math></p>})}}).collect_view()}
                </section><section hidden=move||active()!="Methods"><h2>"Methods and settings"</h2>{method_controls}<div class="method-grid">
                {move||methods().into_iter().map(|m|view!{<article>{if items(&m["parameters"]).is_empty(){
                    pair(&m["evidence"],view!{<h3>{text(&m,"name")}</h3>}).into_any()
                }else{view!{<h3>{text(&m,"name")}</h3>{conditions(&m["parameters"])}{evidence(&m["evidence"])}}.into_any()}}</article>}).collect_view()}
                </div></section><section hidden=move||active()!="Controls"><h2>"Shared conditions"</h2>{conditions(&plan["conditions"])}
                <details><summary>"Control proposals, gaps and coverage"</summary><details><summary>"Proposed stricter controls"</summary>{items(&plan["stricter_controls"]).into_iter().map(|c|view!{<p><strong>{text(&c,"name")}</strong>" · "{display(&c["value"])}" · "{text(&c,"rationale")}</p>}).collect_view()}</details>
                <details><summary>"Unreported or unconfirmed settings"</summary><ul>{items(&plan["missing_parameters"]).into_iter().map(|p|view!{<li>{display(&p)}</li>}).collect_view()}</ul></details>
                <details><summary>"Why methods were included or excluded"</summary>{items(&plan["coverage"]["evidence"]).iter().map(evidence).collect_view()}
                {items(&plan["coverage"]["exclusions"]).into_iter().map(|e|view!{<p>{text(&e,"name")}" · "{text(&e,"reason")}</p>{evidence(&e["evidence"])}}).collect_view()}</details></details>
                </section><section hidden=move||active()!="Reported results"><h2>"Results reported in the paper, not measured in this run"</h2>{review::reported(&plan["reported_results"])}
                </section>
            })
        }}
        {move||{
            let value=state.get();let bundle=value["bundle"].clone();
            let planned = value["status"] == "planned";
            let ready = review::ready(&value);
            (!bundle.is_null()).then(||view!{
                <section hidden=move||active()!="Experiment"><h2>"Experiment plan for review"</h2>
                <dl><dt>"Fidelity"</dt><dd>{text(&bundle,"fidelity")}</dd><dt>"Seeds"</dt><dd>{display(&bundle["seeds"])}</dd></dl>
                <p>"All methods use the same initial checkpoint, inputs, and evaluation set. The method code receives neither the ground truth nor the evaluation code. The evaluator reloads the checkpoint in a separate process."</p>
                <details><summary>"Controls, metrics, predefined tolerances, and changes"</summary><pre>{serde_json::to_string_pretty(&json!({"variants":bundle["variants"],"metrics":bundle["metrics"],"config":bundle["config"],"assets":bundle["assets"]})).unwrap_or_default()}</pre></details>
                <details><summary>"Code for data handling, modeling, and independent evaluation"</summary><pre>{text(&bundle,"protocol")}</pre></details>
                <details><summary>"Code for each method"</summary><pre>{text(&bundle,"methods")}</pre></details>
                </section><section class="review-page" hidden=move||active()!="Review">
                {(planned || !value["review"].is_null()).then(||review::panel(&value,busy,move |finding,choice|submit(Some((finding,choice)))))}
                <details><summary>"Limits on interpretation"</summary><ul>{items(&bundle["limitations"]).into_iter().map(|l|view!{<li>{display(&l)}</li>}).collect_view()}</ul></details>
                {(planned && ready).then(move ||view!{
                    <label class="review-consent"><input type="checkbox" disabled=move||!ready||busy.get() prop:checked=move||reviewed.get() on:change=move|e|reviewed.set(event_target_checked(&e))/>"I’ve reviewed the evidence, code, evaluation criteria and training settings. GPU runs have no time limit."</label>
                    <button class="primary" on:click=move |_|submit(None) disabled=move||!ready||busy.get()||!reviewed.get()>"Start GPU experiment with the reviewed plan"</button>
                })}
                </section>
            })
        }}
        {move||{
            let result=state.get()["result"].clone();
            let (measurement_controls,measurements)=paged(items(&result["measurements"]),"measurements",4);
            (!result.is_null()).then(||view!{
                <section hidden=move||active()!="Measurements"><h2>"Measured results"</h2><p>"Completing a run does not mean it reproduced the paper’s results or reached equivalent conclusions. Equivalence is not assessed with fewer than five seeds."</p>
                {measurement_controls}<div class="table-wrap" tabindex="0" role="region" aria-label="Measured results by method"><table><thead><tr><th>"Method"</th><th>"Condition"</th><th>"seed"</th><th>"Independent evaluation score"</th></tr></thead><tbody>
                {move||measurements().into_iter().map(|m|view!{<tr><th>{text(&m,"method")}</th><td>{text(&m,"variant")}</td><td>{display(&m["seed"])}</td><td><dl class="scores">{m["scores"].as_object().into_iter().flatten().map(|(metric,score)|view!{<dt>{metric.clone()}</dt><dd>{display(score)}</dd>}).collect_view()}</dl></td></tr>}).collect_view()}
                </tbody></table></div>{review::sensitivity(&result["sensitivity"])}<details><summary>"Differences and uncertainty under stricter controls"</summary><pre>{serde_json::to_string_pretty(&result["comparisons"]).unwrap_or_default()}</pre></details></section>
            })
        }}
        <div class="slide" hidden=move||active()!="Compare">{move||(!running() && state.with(|v|!v["study"].is_null())).then(||review::comparison(id.get(), history.get()))}</div>
        <Show when=move||!id.get().is_empty()><section hidden=move||active()!="Records"><h2>"Experiment records"</h2><div class="actions">{move||items(&state.get()["artifacts"]).into_iter().filter_map(|v|{let file=v.as_str()?;let href=format!("./api/experiment/artifact?id={}&file={file}",id.get());Some(view!{<a href=href download>{file.to_owned()}</a>})}).collect_view()}</div>
        <details><summary>"Run log"</summary><pre>{move||items(&state.get()["events"]).iter().rev().take(40).map(|e|e.to_string()).collect::<Vec<_>>().join("\n")}</pre></details></section></Show>
        </main><footer><Show when=move||!id.get().is_empty()><button id="open-chat" type="button" aria-haspopup="dialog" aria-controls="research-chat">"DSH chat"</button></Show><Show when=move||!state.get()["paper_url"].is_null()><a href=move||text(&state.get(),"paper_url") target="_blank" rel="noreferrer">"Original paper"</a></Show></footer>
    }
}
