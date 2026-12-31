use crate::transport::{remember, request, stored};
use leptos::prelude::*;
use serde_json::{Value, json};
use wasm_bindgen_futures::spawn_local;
const PAPER: &str = "https://arxiv.org/html/2402.09353v6";
fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().into()
}
fn status(v: &Value) -> &'static str {
    match v["status"].as_str().unwrap_or("") {
        "extracting" => "Extracting experiment settings from the paper",
        "planned" => "Extraction complete · Review the training plan",
        "training" => "Training and evaluating on the GPU",
        "repairing" => "DSH is diagnosing and fixing the failure",
        "completed" => "Comparison complete",
        "cancelled" => "Stopped",
        "interrupted" => "Interrupted when the app closed",
        "failed" => "Run failed",
        _ => "Start with a paper",
    }
}
fn events(v: &Value) -> Vec<Value> {
    v["events"].as_array().cloned().unwrap_or_default()
}
fn result(v: &Value, method: &str) -> Option<Value> {
    events(v)
        .into_iter()
        .rev()
        .take_while(|v| v["kind"] != "training_attempt")
        .find(|v| v["kind"] == "method_result" && v["method"] == method)
}
fn number(v: &Value) -> String {
    v.as_f64()
        .map(|v| format!("{v:.4}"))
        .unwrap_or_else(|| "—".into())
}
fn artifact(id: &str, file: &str) -> String {
    format!("./api/experiment/artifact?id={id}&file={file}")
}
fn method_stats(m: Option<Value>) -> impl IntoView {
    let v = m.unwrap_or(Value::Null);
    let steps = v["steps"]
        .as_u64()
        .map(|n| n.to_string())
        .unwrap_or_else(|| "—".into());
    let parameters = v["trainable_parameters"]
        .as_u64()
        .map(|n| n.to_string())
        .unwrap_or_else(|| "—".into());
    view! {<dl><dt>"Completed updates"</dt><dd>{steps}</dd><dt>"Trainable parameters"</dt><dd>{parameters}</dd><dt>"Training time (seconds)"</dt><dd>{number(&v["training_seconds"])}</dd></dl>}
}
async fn refresh(
    id: RwSignal<String>,
    state: RwSignal<Value>,
    error: RwSignal<String>,
    polling: RwSignal<bool>,
) {
    if id.get_untracked().is_empty() || polling.get_untracked() {
        return;
    }
    polling.set(true);
    match request(
        "GET",
        &format!("./api/experiment/run?id={}", id.get_untracked()),
        None,
    )
    .await
    {
        Ok(v) => {
            state.set(v);
            error.set(String::new());
        }
        Err(e) => error.set(e),
    }
    polling.set(false);
}
pub fn experiment() -> impl IntoView {
    let url = RwSignal::new(PAPER.to_string());
    let id = RwSignal::new(stored());
    let state = RwSignal::new(Value::Null);
    let error = RwSignal::new(String::new());
    let busy = RwSignal::new(false);
    let polling = RwSignal::new(false);
    let history = RwSignal::new(Vec::<Value>::new());
    let show_agent = RwSignal::new(false);
    let running = move || {
        matches!(
            state.get()["status"].as_str(),
            Some("extracting" | "training" | "repairing")
        )
    };
    spawn_local(async move {
        if let Ok(v) = request("GET", "./api/experiment/runs", None).await {
            history.set(v.as_array().cloned().unwrap_or_default());
        }
        refresh(id, state, error, polling).await;
    });
    let interval = gloo_timers::callback::Interval::new(2000, move || {
        if running() {
            spawn_local(refresh(id, state, error, polling));
        }
    });
    let _timer = StoredValue::new_local(interval);
    let start = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        if busy.get_untracked() || running() {
            return;
        }
        busy.set(true);
        error.set(String::new());
        spawn_local(async move {
            match request(
                "POST",
                "./api/experiment/start",
                Some(json!({"paper_url":url.get_untracked()})),
            )
            .await
            {
                Ok(v) => {
                    let new_id = text(&v, "id");
                    remember(&new_id);
                    id.set(new_id);
                    refresh(id, state, error, polling).await;
                }
                Err(e) => error.set(e),
            }
            busy.set(false);
        });
    };
    let train = move |_| {
        if busy.get_untracked() {
            return;
        }
        busy.set(true);
        spawn_local(async move {
            match request(
                "POST",
                "./api/experiment/train",
                Some(json!({"id":id.get_untracked()})),
            )
            .await
            {
                Ok(_) => refresh(id, state, error, polling).await,
                Err(e) => error.set(e),
            }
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
                Ok(_) => refresh(id, state, error, polling).await,
                Err(e) => error.set(e),
            }
            busy.set(false);
        });
    };
    view! {
        <header><strong>"LoRA / DoRA"</strong><span>"From paper to training"</span></header>
        <main>
        <section class="intro"><p class="eyebrow">"PAPER → PLAN → TRAIN → COMPARE"</p><h1>"One paper, two fine-tuning methods"</h1><p>"DSH extracts the settings and supporting evidence from the paper. Once you confirm the plan, both LoRA and DoRA train on the same pretrained model and data."</p>
        <form on:submit=start><label for="paper-url">"Paper URL"</label><div class="input-row"><input id="paper-url" type="url" required aria-describedby="paper-help paper-error" aria-invalid=move||!error.get().is_empty() prop:value=move||url.get() on:input=move|e|url.set(event_target_value(&e)) disabled=move||busy.get()||running()/><button class="primary" type="submit" disabled=move||busy.get()||running()>"Extract plan from paper"</button></div></form>
        <p id="paper-help" class="muted">"This version covers the commonsense reasoning experiment in version 6 of the DoRA paper. The app downloads public models and datasets automatically as needed."</p></section>
        <p id="paper-error" class="error" role="alert">{move||error.get()}</p>
        <section class="run" aria-live="polite"><div class="section-heading"><h2>{move||status(&state.get())}</h2><div class="actions"><Show when=move||running()><button class="danger" on:click=stop disabled=move||busy.get()>"Stop"</button></Show><Show when=move||!id.get().is_empty()><button on:click=move |_|show_agent.update(|v|*v = !*v)>{move||if show_agent.get(){"Close extraction chat"}else{"DSH extraction chat"}}</button></Show></div></div>
        {move||state.get()["error"].as_str().map(|s|view!{<p class="error">{s.to_string()}</p>})}
        {move||events(&state.get()).into_iter().filter(|v|matches!(v["kind"].as_str(),Some("diagnosis"|"repair_applied"|"repair_retry"))).map(|v|{let label=if v["kind"]=="diagnosis"{"Cause of failure"}else{"Recovery"};view!{<p><strong>{label}</strong>" · "{text(&v,"message")}<a href=format!("./agent?session={}",text(&v,"session_id")) target="_blank" rel="noreferrer">"DSH recovery chat"</a></p>}}).collect_view()}
        {move||{let s=state.get();let last=events(&s).into_iter().rev().find(|v|matches!(v["kind"].as_str(),Some("microstep"|"step"|"download"|"loading"|"paper")));last.map(|v|{let message=match v["kind"].as_str(){Some("microstep")=>format!("{} · update {} · batch accumulation {}/{} · loss {}",text(&v,"method"),v["step"],v["micro"],v["batch_size"],number(&v["loss"])),Some("step")=>format!("{} · update {} complete · loss {}",text(&v,"method"),v["step"],number(&v["loss"])),Some("download")=>format!("Downloading asset · {}",text(&v,"file")),Some("loading")=>format!("Loading the {} model onto the GPU and evaluating baseline performance.",text(&v,"method")),_=>text(&v,"message")};view!{<p class="progress">{message}</p>}})}}
        </section>
        <Show when=move||show_agent.get()&&!id.get().is_empty()><section class="agent"><iframe title="DSH paper extraction chat" src=move||format!("./agent?session={}",id.get())></iframe></section></Show>
        {move||{let s=state.get();let p=s["paper_plan"].clone();(!p.is_null()).then(||{let rows=[("model","Model used in the paper"),("dataset","Training data"),("optimizer","Optimizer"),("scheduler","Learning rate schedule"),("rank","rank"),("alpha","alpha"),("dropout","dropout"),("learning_rate_lora","LoRA learning rate"),("learning_rate_dora","DoRA learning rate"),("batch_size","Effective batch size"),("epochs","epoch"),("warmup_steps","warmup"),("targets","Target modules")];view!{<section><h2>"Plan extracted from the paper"</h2><p>{text(&p["claim"],"text")}</p><div class="table-wrap" tabindex="0" role="region" aria-label="Settings and supporting evidence from the paper"><table><thead><tr><th>"Setting"</th><th>"Reported value"</th><th>"Supporting passage"</th></tr></thead><tbody>{rows.into_iter().map(|(key,label)|{let v=p[key].clone();let value=if v.is_null(){"Not reported · This run uses the same learning rate as DoRA".into()}else if let Some(t)=v["value"].as_str(){t.to_string()}else{v["value"].to_string()};view!{<tr><th>{label}</th><td>{value}</td><td><details><summary>{text(&v["evidence"],"source_id")}</summary><blockquote>{text(&v["evidence"],"quote")}</blockquote></details></td></tr>}}).collect_view()}</tbody></table></div>
        <div class="adaptation"><h3>"Run settings for this device"</h3><p>"This run uses the public SmolLM2-135M model because the model in the paper requires access approval. The context length is 128 tokens, with up to 128 updates. LoRA and DoRA use the same data and update count, without a time limit. The app accumulates gradients one example at a time."</p><p>"The app compares negative log-likelihood (NLL) before and after training on four examples from each of eight commonsense reasoning datasets. Lower NLL is better. It differs from the accuracy metric reported in the paper. These results do not establish that the run reproduced the paper or that DoRA is generally superior."</p></div>
        <Show when=move||state.get()["status"]=="planned"><button class="primary" on:click=train disabled=move||busy.get()>"Start GPU training with this plan"</button></Show>
        <details><summary>"Settings not verified in the paper"</summary><ul>{p["missing_parameters"].as_array().cloned().unwrap_or_default().into_iter().map(|v|view!{<li>{v.as_str().unwrap_or_default().to_string()}</li>}).collect_view()}</ul></details></section>}})}}
        {move||{let s=state.get();let l=result(&s,"lora");let d=result(&s,"dora");(l.is_some()||d.is_some()).then(||{let methods=[("LoRA",l.clone()),("DoRA",d.clone())];let tasks=l.as_ref().or(d.as_ref()).and_then(|v|v["after"].as_object()).map(|o|o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default();view!{<section><h2>"Measured results"</h2><p class="muted">{move||if events(&state.get()).iter().any(|v|v["verification"]==true){"Small-scale verification run · One update per method · One BoolQ example"}else{"Same starting model, training order and evaluation examples"}}</p><div class="method-grid">{methods.into_iter().map(|(name,m)|view!{<article><h3>{name}</h3>{method_stats(m)}</article>}).collect_view()}</div><div class="table-wrap" tabindex="0" role="region" aria-label="Measured results for LoRA and DoRA"><table><thead><tr><th>"Evaluation · NLL ↓"</th><th>"Before training"</th><th>"LoRA"</th><th>"DoRA"</th></tr></thead><tbody>{tasks.into_iter().map(|task|{let base=l.as_ref().or(d.as_ref()).map(|v|number(&v["before"][&task]["mean_causal_nll"])).unwrap_or_else(||"—".into());let lv=l.as_ref().map(|v|number(&v["after"][&task]["mean_causal_nll"])).unwrap_or_else(||"—".into());let dv=d.as_ref().map(|v|number(&v["after"][&task]["mean_causal_nll"])).unwrap_or_else(||"—".into());view!{<tr><th>{task}</th><td>{base}</td><td>{lv}</td><td>{dv}</td></tr>}}).collect_view()}</tbody></table></div></section>}})}}
        <Show when=move||!id.get().is_empty()><section><h2>"Experiment records"</h2><div class="actions">{[ ("paper-plan.json","Plan with sources"),("execution.json","Actual run settings"),("result.json","Comparison results")].into_iter().map(|(file,label)|view!{<a href=move||artifact(&id.get(),file) download=file>{label}</a>}).collect_view()}</div><p class="muted">"You can download the adapter and optimizer state for each method that finished training. Downloads exclude the base model."</p><div class="actions">{["lora","dora"].into_iter().map(|m|view!{<Show when=move||result(&state.get(),m).is_some()><a href=move||artifact(&id.get(),&format!("{m}.burnpack")) download>{format!("{m} adapter")}</a><a href=move||artifact(&id.get(),&format!("{m}.optimizer.burnpack")) download>{format!("{m} optimizer")}</a></Show>}).collect_view()}</div><details><summary>"Run log"</summary><pre>{move||events(&state.get()).iter().rev().take(40).map(|v|serde_json::to_string(v).unwrap_or_default()).collect::<Vec<_>>().join("\n")}</pre></details></section></Show>
        <Show when=move||!history.get().is_empty()><section><label for="history">"Previous experiments"</label><select id="history" prop:value=move||id.get() disabled=running on:change=move|e|{let value=event_target_value(&e);remember(&value);id.set(value);spawn_local(refresh(id,state,error,polling));}><option value="">"Select an experiment"</option>{move||history.get().into_iter().map(|v|view!{<option value=text(&v,"id")>{format!("{} · {}",text(&v,"created"),status(&v))}</option>}).collect_view()}</select></section></Show>
        </main><footer><a href=PAPER target="_blank" rel="noreferrer">"DoRA: Weight-Decomposed Low-Rank Adaptation · v6"</a></footer>
    }
}
