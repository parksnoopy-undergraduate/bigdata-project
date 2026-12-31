use crate::api;
use leptos::prelude::*;
use serde_json::{Value, json};
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

const PATH: &str = "./api/research/workflow";
const STORAGE: &str = "research-workflow-session";

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}
fn records(v: &Value, key: &str) -> Vec<Value> {
    v.get("state")
        .and_then(|s| s.get(key))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}
fn field(initial: &str) -> RwSignal<String> {
    RwSignal::new(initial.to_string())
}
fn parse(s: &str, name: &str) -> Result<Value, String> {
    serde_json::from_str(s).map_err(|_| format!("Check the JSON format for {name}."))
}
fn encode(bytes: &[u8]) -> String {
    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
}
fn file(event: web_sys::Event) -> Option<web_sys::File> {
    event
        .target()?
        .dyn_into::<web_sys::HtmlInputElement>()
        .ok()?
        .files()?
        .get(0)
}
fn input(label: &'static str, signal: RwSignal<String>, required: bool) -> impl IntoView {
    view! { <label>{label}<input required=required prop:value=move || signal.get() on:input=move |e| signal.set(event_target_value(&e))/></label> }
}
fn textarea(
    label: &'static str,
    signal: RwSignal<String>,
    rows: u32,
    required: bool,
) -> impl IntoView {
    view! { <label>{label}<textarea rows=rows required=required prop:value=move || signal.get() on:input=move |e| signal.set(event_target_value(&e))></textarea></label> }
}
#[derive(Clone, Copy)]
struct App {
    view: RwSignal<Option<Value>>,
    session: RwSignal<String>,
    busy: RwSignal<bool>,
    conflict: RwSignal<bool>,
    error: RwSignal<String>,
    notice: RwSignal<String>,
    tracking: RwSignal<bool>,
    consent: RwSignal<bool>,
}
impl App {
    fn accept(self, result: Value, switching: bool) -> Result<(), String> {
        let id = text(&result, "session_id");
        let rev = result
            .get("revision")
            .and_then(Value::as_u64)
            .ok_or("Could not verify the task status on the server.")?;
        if id.is_empty() || !result.get("state").is_some_and(Value::is_object) {
            return Err("Could not verify the task status on the server.".into());
        }
        if !switching
            && !self.session.get_untracked().is_empty()
            && self.session.get_untracked() != id
        {
            return Err("This response belongs to another research session.".into());
        }
        let old = self.view.get_untracked();
        if !switching
            && old
                .as_ref()
                .and_then(|v| v.get("revision"))
                .and_then(Value::as_u64)
                .is_some_and(|r| r > rev)
        {
            return Ok(());
        }
        if old.as_ref().and_then(|v| v.get("selected_model")) != result.get("selected_model") {
            self.consent.set(false);
        }
        self.tracking
            .set(result.pointer("/extraction/status").and_then(Value::as_str) == Some("running"));
        if result["read_only"] == true {
            self.notice.set(
                "Research records in the old format are read-only. Keep the original source and start a new study."
                    .into(),
            );
        }
        self.session.set(id);
        self.view.set(Some(result));
        Ok(())
    }
    async fn refresh(self) {
        let id = self.session.get_untracked();
        if id.is_empty() || self.busy.get_untracked() {
            return;
        }
        match api::request("GET", &format!("{PATH}?session={id}"), None).await {
            Ok(v) if self.session.get_untracked() == id && !self.busy.get_untracked() => {
                match self.accept(v, false) {
                    Ok(()) => {
                        self.error.set(String::new());
                        self.conflict.set(false);
                    }
                    Err(e) => self.error.set(e),
                }
            }
            Err(e) => self.error.set(e),
            _ => (),
        }
    }
    async fn action(self, name: &str, payload: Value) -> bool {
        if self.busy.get_untracked()
            || self.conflict.get_untracked()
            || (name != "create" && self.view.get_untracked().is_none())
        {
            return false;
        }
        self.busy.set(true);
        self.error.set(String::new());
        self.notice.set(String::new());
        let mut envelope = json!({"action": name, "payload": payload});
        if name != "create" {
            envelope["session_id"] = json!(self.session.get_untracked());
            envelope["revision"] =
                self.view.get_untracked().unwrap_or(Value::Null)["revision"].clone();
        }
        let result = api::request("POST", PATH, Some(envelope)).await;
        let success = match result {
            Ok(v) if name == "export" => match v.get("notebook_json").and_then(Value::as_str) {
                Some(notebook) => match api::download("research.ipynb", notebook) {
                    Ok(()) => {
                        self.notice.set("Notebook saved.".into());
                        true
                    }
                    Err(e) => {
                        self.error.set(e);
                        false
                    }
                },
                None => {
                    self.error
                        .set("Could not verify the notebook response.".into());
                    false
                }
            },
            Ok(v) => match self.accept(v, name == "create") {
                Ok(()) => {
                    if name == "create"
                        && api::remember(STORAGE, &self.session.get_untracked()).is_err()
                    {
                        self.notice.set("Could not save the session ID in your browser. Keep a separate copy of the ID.".into());
                    }
                    true
                }
                Err(e) => {
                    self.error.set(e);
                    self.conflict.set(true);
                    false
                }
            },
            Err(e) => {
                self.error.set(format!(
                    "{e} Refresh the status, check your input and submit the request again."
                ));
                if name != "create" {
                    self.conflict.set(true);
                }
                false
            }
        };
        self.busy.set(false);
        success
    }
    fn fire(self, name: &'static str, payload: Value) {
        spawn_local(async move {
            self.action(name, payload).await;
        });
    }
    fn disabled(self) -> bool {
        self.busy.get()
            || self.conflict.get()
            || self
                .view
                .get()
                .is_some_and(|value| value["read_only"] == true)
    }
}

pub fn research() -> impl IntoView {
    let app = App {
        view: RwSignal::new(None),
        session: field(""),
        busy: RwSignal::new(false),
        conflict: RwSignal::new(false),
        error: field(""),
        notice: field(""),
        tracking: RwSignal::new(false),
        consent: RwSignal::new(false),
    };
    let restoring = RwSignal::new(true);
    let has_view = Memo::new(move |_| app.view.get().is_some());
    let title = field("");
    let open = field("");
    let search = field("");
    let source_name = field("");
    let source_text = field("");
    let source_file = RwSignal::new_local(None::<web_sys::File>);
    let access = field("fulltext");
    let redistribution = RwSignal::new(false);
    let selected = field("");
    let proposals = field("");
    let method = field("");
    let task = field("");
    let dataset = field("");
    let split = field("");
    let metric = field("");
    let metric_version = field("");
    let direction = field("");
    let cutoff = field("");
    let aggregation = field("");
    let unit = field("");
    let value = field("");
    let page = field("1");
    let quote = field("");
    let conditions = field("");
    let notes = RwSignal::new(std::collections::HashMap::<String, String>::new());
    let left = field("");
    let right = field("");
    let question = field("");
    let profile = field("numeric.sort/v1");
    let inputs = field("");
    let references = field("");
    let methods = field("");
    let a_id = field("");
    let a_kind = field("builtin");
    let a_impl = field("");
    let b_id = field("");
    let b_kind = field("builtin");
    let b_impl = field("");
    let observation_ids = RwSignal::new(Vec::<String>::new());
    let seed = field("0");
    let timeout = field("10");
    let memory = field("256");
    let import_file = RwSignal::new_local(None::<web_sys::File>);
    if let Some(id) = api::stored(STORAGE) {
        app.session.set(id);
    }
    spawn_local(async move {
        app.refresh().await;
        restoring.set(false);
    });
    let timer = gloo_timers::callback::Interval::new(2000, move || {
        if app.tracking.get_untracked() && !app.busy.get_untracked() {
            spawn_local(async move {
                app.refresh().await;
            });
        }
    });
    let _timer = StoredValue::new_local(timer);
    view! {
    <main class="research-page" aria-labelledby="research-title">
      <div class="intro"><p class="eyebrow">"Research workspace"</p><h1 id="research-title" tabindex="-1">"Track your study from evidence to execution"</h1><p>"Add your sources and data, review the evidence, then approve the plan. Running a registered task does not guarantee that you’ll reproduce the paper’s results."</p></div>
      <section class="cell"><h2>"Open a study"</h2><form on:submit=move |e| { e.prevent_default(); let id = open.get_untracked(); let valid = id.starts_with("session-") && id.len() == 44 && id[8..].bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase() || c == b'-'); if !valid { app.error.set("Enter a valid research session ID.".into()); return; } else if app.busy.get_untracked() { return; } app.busy.set(true); spawn_local(async move { match api::request("GET", &format!("{PATH}?session={id}"), None).await { Ok(v) => match app.accept(v, true) { Ok(()) => { app.conflict.set(false); if let Err(e) = api::remember(STORAGE, &id) { app.notice.set(e); } }, Err(e) => app.error.set(e) }, Err(e) => app.error.set(e) } app.busy.set(false); }); }>{input("Saved research session ID", open, true)}<div class="actions"><button disabled=move || app.busy.get()>"Load study"</button>{move || app.view.get().map(|_| view! { <button type="button" disabled=move || app.busy.get() on:click=move |_| { app.session.set(String::new()); app.view.set(None); app.conflict.set(false); app.error.set(String::new()); app.notice.set(String::new()); selected.set(String::new()); left.set(String::new()); right.set(String::new()); observation_ids.set(vec![]); notes.set(Default::default()); app.consent.set(false); app.tracking.set(false); if let Some(w) = web_sys::window() && let Ok(Some(s)) = w.local_storage() { let _ = s.remove_item(STORAGE); } }>"Start a new study"</button> })}</div></form></section>
      {move || (!app.error.get().is_empty()).then(|| view!{ <p class="research-message" role="alert">{move || app.error.get()}</p> })}
      {move || (!app.notice.get().is_empty()).then(|| view!{ <p class="research-message" role="status">{move || app.notice.get()}</p> })}
      {move || (app.busy.get() || app.tracking.get()).then(|| view!{ <p class="research-message" role="status">"Processing request · No automatic retries. "<button on:click=move |_| { let v = app.view.get_untracked(); if let Some(v) = v { let body = json!({"action":"stop","payload":{},"session_id":app.session.get_untracked(),"revision":v["revision"]}); spawn_local(async move { match api::request("POST", PATH, Some(body)).await { Ok(v) => { if let Err(e) = app.accept(v, false) { app.error.set(e); } else { app.tracking.set(false); app.notice.set("Stop requested. Check the saved records.".into()); } }, Err(e) => app.error.set(e) } }); } }>"Stop research task"</button></p> })}
      {move || if restoring.get() { view! { <p class="research-message" role="status">"Checking the saved session…"</p> }.into_any() } else if !has_view.get() { view!{ <section class="cell"><h2>"Start a new study"</h2><form on:submit=move |e| { e.prevent_default(); app.fire("create", json!({"title":title.get_untracked()})); }>{input("Study title",title,true)}<button class="primary" disabled=move || app.busy.get()>"Create study"</button></form>{move || (!app.session.get().is_empty()).then(|| view!{<p>"Could not load the saved session: "<code>{move || app.session.get()}</code></p><button on:click=move |_| spawn_local(async move { app.refresh().await; })>"Reload"</button>})}</section> }.into_any() } else { view! {
      <section class="cell"><h2>{move || app.view.get().map(|v| text(&v["state"],"title")).unwrap_or_default()}</h2><p>"Session ID: "<code>{move || app.session.get()}</code>" · Revision "{move || app.view.get().map(|v| v["revision"].to_string()).unwrap_or_default()}</p><div class="actions"><button disabled=move || app.busy.get() on:click=move |_| spawn_local(async move { app.refresh().await; })>"Refresh status"</button><button disabled=move || app.disabled() on:click=move |_| app.fire("export",json!({}))>"Save notebook"</button></div><p class="note">"Your browser stores only the session ID. Refreshing does not send a model request or start a run."</p></section>
      <section class="cell"><h2>"Find related papers"</h2><p>"Your query goes to Crossref. The app does not automatically add results as source material or reviewed evidence."</p><form on:submit=move |e| {e.prevent_default(); app.fire("search",json!({"query":search.get_untracked(),"limit":5}));}>{input("Literature search terms",search,true)}<button disabled=move || app.disabled()>"Search bibliographic records"</button></form>{move || records(&app.view.get().unwrap_or(Value::Null),"searches").into_iter().map(|v| view!{<article class="research-record"><h3>{text(&v,"query")}</h3><pre>{api::pretty(&v["results"])}</pre></article>}).collect_view()}</section>
      <section class="cell"><h2>"1. Add a source"</h2><p>"Add text or a PDF with extractable text. OCR is not available for scanned PDFs."</p><form on:submit=move |e| { e.prevent_default(); spawn_local(async move { let f = source_file.get_untracked(); let result = if let Some(f) = f { if f.size() > 2_000_000.0 { Err("The file exceeds the server’s 2 MB upload limit.".to_string()) } else { let media = if f.name().to_lowercase().ends_with(".pdf") || f.type_() == "application/pdf" { "application/pdf" } else { "text/plain" }; if media == "text/plain" && !f.type_().is_empty() && f.type_() != "text/plain" { Err("Upload a plain text file or a PDF with extractable text.".into()) } else { api::file_base64(&f).await.map(|data| (media, data, f.name())) } } } else { let txt = source_text.get_untracked(); if txt.len() > 2_000_000 { Err("The text exceeds the server’s 2 MB upload limit.".into()) } else { Ok(("text/plain",encode(txt.as_bytes()),"source.txt".into())) } }; match result { Ok((media,data,name)) => { let n = source_name.get_untracked(); if app.action("source",json!({"name":if n.is_empty(){name}else{n},"media_type":media,"content_base64":data,"access_level":access.get_untracked(),"redistribution_allowed":redistribution.get_untracked()})).await { source_text.set(String::new()); source_name.set(String::new()); source_file.set(None); redistribution.set(false); } }, Err(e) => app.error.set(e) } }); }>{input("Source name",source_name,true)}<label>"Choose a file (text or PDF)"<input type="file" accept="text/plain,application/pdf,.txt,.pdf" on:change=move |e| source_file.set(file(e))/></label>{textarea("Paste text here if you haven’t selected a file",source_text,5,false)}<label>"Source coverage"<select aria-label="Source coverage" prop:value=move || access.get() on:change=move |e| access.set(event_target_value(&e))><option value="fulltext">"Full text"</option><option value="abstract">"Abstract"</option><option value="metadata">"Bibliographic metadata"</option></select></label><label class="research-check"><input type="checkbox" prop:checked=move || redistribution.get() on:change=move |e| redistribution.set(event_target_checked(&e))/>" Allow redistribution of the original source"</label><button class="primary" disabled=move || app.disabled() || (source_file.get().is_none() && source_text.get().is_empty())>"Add source"</button></form>
      {move || records(&app.view.get().unwrap_or(Value::Null),"sources").into_iter().map(|v| { let mut safe = v.clone(); if let Some(m) = safe.as_object_mut() {m.remove("pages");m.remove("content_base64");m.remove("original_base64");} let pages = v["pages"].as_array().cloned().unwrap_or_default(); view!{<article class="research-record"><h3>{text(&v,"name")}</h3><p>"ID: "<code>{text(&v,"id")}</code></p><p>"Coverage: "{text(&v,"access_level")}" · Format: "{text(&v,"media_type")}</p><details><summary>"Page text and provenance"</summary>{pages.into_iter().map(|p| view!{<h4>"Page "{p["page"].to_string()}</h4><pre class="research-text">{text(&p,"text")}</pre>}).collect_view()}<details><summary>"Source record"</summary><pre>{api::pretty(&safe)}</pre></details></details></article>} }).collect_view()}</section>
      <section class="cell"><h2>"2. Propose and review evidence"</h2><p>"Quote the page exactly. Verifying a quote’s location does not mean a human reviewer has accepted its content."</p><label>"Select a source"<select aria-label="Select a source" prop:value=move || selected.get() on:change=move |e| selected.set(event_target_value(&e))><option value="">"Select a source"</option>{move || records(&app.view.get().unwrap_or(Value::Null),"sources").into_iter().map(|v| view!{<option value=text(&v,"id")>{format!("{} · {}",text(&v,"name"),text(&v,"id"))}</option>}).collect_view()}</select></label>
      {move || { let model = app.view.get().unwrap_or(Value::Null)["selected_model"].clone(); if model.is_object() { view!{<p>"Drafting model: "<code>{format!("{} / {}",text(&model,"provider"),text(&model,"model"))}</code></p><label class="research-check"><input type="checkbox" prop:checked=move || app.consent.get() on:change=move |e| app.consent.set(event_target_checked(&e))/>" I agree to send the source text to the selected model for a first draft. This does not confirm scientific validity or authorize paid requests."</label><button disabled=move || app.disabled() || app.tracking.get() || selected.get().is_empty() || !app.consent.get() on:click=move |_| { let model = model.clone(); spawn_local(async move { if app.action("consent",json!({"provider":text(&model,"provider"),"model":text(&model,"model"),"scope":"draft_extraction"})).await { app.action("extract",json!({"source_id":selected.get_untracked()})).await; } app.consent.set(false); }); }>"Extract a draft with AI"</button>}.into_any() } else {view!{<p>"Could not identify the selected model. Choose a model in DSH chat and refresh the status. You can still enter evidence manually."</p>}.into_any()} }}
      {move || { let v = app.view.get().unwrap_or(Value::Null); v.get("extraction").filter(|x| x.is_object()).map(|x| {let status = match text(x,"status").as_str() {"running"=>"In progress","completed"=>"Verified proposals saved","interrupted"=>"Interrupted · No automatic retry",_=>"Failed · Check the source and chat history"}; view!{<p>"Extraction status: "{status}</p>} }) }}
      <details><summary>"Enter one observation manually"</summary><form on:submit=move |e| {e.prevent_default(); let c = if conditions.get_untracked().is_empty(){Ok(json!({}))}else{parse(&conditions.get_untracked(),"conditions")}; match c {Ok(c)=>app.fire("propose",json!({"source_id":selected.get_untracked(),"observations":[{"method":method.get_untracked(),"task":task.get_untracked(),"dataset":dataset.get_untracked(),"split":split.get_untracked(),"metric":metric.get_untracked(),"metric_version":metric_version.get_untracked(),"direction":direction.get_untracked(),"cutoff":if cutoff.get_untracked().is_empty(){Value::Null}else{json!(cutoff.get_untracked())},"aggregation":aggregation.get_untracked(),"unit":unit.get_untracked(),"value":value.get_untracked(),"conditions":c,"evidence":[{"page":page.get_untracked().parse::<u64>().unwrap_or(0),"quote":quote.get_untracked()}]}]})),Err(e)=>app.error.set(e)} }><div class="research-grid">{input("Method",method,true)}{input("Task",task,true)}{input("Dataset",dataset,true)}{input("Split",split,true)}{input("Metric",metric,true)}{input("Metric version",metric_version,true)}{input("Direction",direction,true)}{input("Cutoff (leave blank if none)",cutoff,false)}{input("Aggregation",aggregation,true)}{input("Unit",unit,true)}{input("Value (decimal string)",value,true)}<label>"Page number"<input type="number" min="1" required prop:value=move || page.get() on:input=move |e| page.set(event_target_value(&e))/></label></div>{textarea("Exact quote",quote,3,true)}{textarea("Conditions as a JSON object (leave blank if none)",conditions,4,false)}<button disabled=move || app.disabled() || selected.get().is_empty()>"Save proposed observation"</button></form></details>
      <details><summary>"Propose observations as JSON"</summary><p>"Include these fields in each observation: method, task, dataset, split, metric, metric_version, direction, cutoff, aggregation, unit, value, conditions and evidence."</p>{textarea("Observations as a JSON array",proposals,10,false)}<button disabled=move || app.disabled() || selected.get().is_empty() || proposals.get().is_empty() on:click=move |_| match parse(&proposals.get_untracked(),"proposed observations"){Ok(p)=>app.fire("propose",json!({"source_id":selected.get_untracked(),"observations":p})),Err(e)=>app.error.set(e)}>"Save proposals"</button></details>
      {move || {let state=app.view.get().unwrap_or(Value::Null); let reviews=records(&state,"reviews"); records(&state,"observations").into_iter().map(|o| {let id=text(&o,"id"); let review=reviews.iter().rev().find(|r| text(r,"observation_id")==id).map(|r|text(r,"decision")).unwrap_or_default(); let status=match review.as_str(){"accepted"=>"Accepted","rejected"=>"Rejected",_=>"Not reviewed"}; let id1=id.clone();let id2=id.clone();let id3=id.clone(); view!{<article class="research-record"><h3>{format!("{} · {}",text(&o,"method"),text(&o,"metric"))}</h3><p>"ID: "<code>{id.clone()}</code>" · Source: "<code>{text(&o,"source_id")}</code></p><p>{format!("{} / {} · {} {}",text(&o,"dataset"),text(&o,"split"),text(&o,"value"),text(&o,"unit"))}</p><p>"Review status: "{status}</p>{o["evidence"].as_array().cloned().unwrap_or_default().into_iter().map(|e|view!{<blockquote>"Page "{e["page"].to_string()}": "{text(&e,"quote")}</blockquote>}).collect_view()}<details><summary>"Full observation and conditions"</summary><pre>{api::pretty(&o)}</pre></details><label>"Review notes"<textarea rows="2" prop:value={let id1=id1.clone(); move || notes.get().get(&id1).cloned().unwrap_or_default()} on:input=move |e| {let id=id1.clone();notes.update(|n|{n.insert(id,event_target_value(&e));});}></textarea></label><div class="actions"><button disabled=move || app.disabled() on:click=move |_| app.fire("review",json!({"observation_id":id2,"decision":"accepted","note":notes.get_untracked().get(&id2).cloned().unwrap_or_default()}))>"Accept as reviewer"</button><button disabled=move || app.disabled() on:click=move |_| app.fire("review",json!({"observation_id":id3,"decision":"rejected","note":notes.get_untracked().get(&id3).cloned().unwrap_or_default()}))>"Reject as reviewer"</button></div></article>} }).collect_view() }}<details><summary>"Review history"</summary>{move || records(&app.view.get().unwrap_or(Value::Null),"reviews").into_iter().map(|r|view!{<pre>{api::pretty(&r)}</pre>}).collect_view()}</details></section>
      <details class="conversation" open><summary>"DSH chat for this session"</summary><a href=move || format!("./agent?session={}",app.session.get()) target="_blank" rel="noopener noreferrer">"Open chat in a new tab"</a><p class="conversation-help">"Chat messages are separate from observations saved on the server. Do not enter your data or reference answers in the chat."</p><iframe title="Research session DSH chat" src=move || format!("./agent?session={}",app.session.get()) referrerpolicy="no-referrer"></iframe></details>
      <section class="cell"><h2>"3. Compare observations"</h2><p>"The app checks separately whether the reported results are comparable and whether a controlled retest is feasible."</p><div class="research-grid"><label>"First observation"<select aria-label="First observation" prop:value=move || left.get() on:change=move |e| left.set(event_target_value(&e))><option value="">"Select"</option>{move || records(&app.view.get().unwrap_or(Value::Null),"observations").into_iter().map(|v|view!{<option value=text(&v,"id")>{format!("{} · {}",text(&v,"method"),text(&v,"id"))}</option>}).collect_view()}</select></label><label>"Second observation"<select aria-label="Second observation" prop:value=move || right.get() on:change=move |e| right.set(event_target_value(&e))><option value="">"Select"</option>{move || records(&app.view.get().unwrap_or(Value::Null),"observations").into_iter().map(|v|view!{<option value=text(&v,"id")>{format!("{} · {}",text(&v,"method"),text(&v,"id"))}</option>}).collect_view()}</select></label></div><button disabled=move || app.disabled() || left.get().is_empty() || right.get().is_empty() || left.get()==right.get() on:click=move |_| app.fire("compare",json!({"left_id":left.get_untracked(),"right_id":right.get_untracked()}))>"Compare both dimensions"</button>{move || records(&app.view.get().unwrap_or(Value::Null),"comparisons").into_iter().map(|v|view!{<article class="research-record"><h3>"Comparison "<code>{text(&v,"id")}</code></h3><p>"Reported results: "{api::pretty(&v["reported_result"])}</p><p>"Controlled retest: "{api::pretty(&v["controlled_retest"])}</p><details><summary>"Reasons by condition and linked records"</summary><pre>{api::pretty(&v)}</pre></details></article>}).collect_view()}</section>
      <section class="cell"><h2>"4. Your data and run plan"</h2><p>"The model does not receive your cases or reference answers. Choose at least two methods to run on the same cases. Python code must define run(inputs) and return an array of records with case_id and value. The built-in retrieval methods are bm25/v1 and bm25_prf_rrf/v1. The latter is a variant that does not use an LLM."</p><form on:submit=move |e| {e.prevent_default(); let result=(|| -> Result<Value,String> {let i=parse(&inputs.get_untracked(),"input cases")?;let r=parse(&references.get_untracked(),"reference answers")?;let m=if methods.get_untracked().trim().is_empty(){json!([{"id":a_id.get_untracked(),"kind":a_kind.get_untracked(),"implementation":a_impl.get_untracked()},{"id":b_id.get_untracked(),"kind":b_kind.get_untracked(),"implementation":b_impl.get_untracked()}])}else{parse(&methods.get_untracked(),"methods")?};let number=|s: RwSignal<String>| s.get_untracked().parse::<i64>().map_err(|_|"Check the numeric inputs.".to_string());Ok(json!({"question":question.get_untracked(),"profile":profile.get_untracked(),"inputs":i,"references":r,"methods":m,"observation_ids":observation_ids.get_untracked(),"seed":number(seed)?,"timeout_seconds":number(timeout)?,"memory_mb":number(memory)?}))})();match result{Ok(p)=>app.fire("plan",p),Err(e)=>app.error.set(e)}}>
      {input("Research question",question,true)}<label>"Registered task"<select aria-label="Registered task" prop:value=move || profile.get() on:change=move |e|profile.set(event_target_value(&e))><option value="numeric.sort/v1">"Sort numbers"</option><option value="text.unique_tokens/v1">"Extract unique words"</option><option value="retrieval.rank/v1">"Rank search results"</option></select></label>{textarea("Input cases as a JSON array (case_id and payload per case)",inputs,6,true)}{textarea("Reference answers as a JSON object keyed by case_id (for retrieval, relevance by document ID)",references,6,true)}<p>"Built-in implementation IDs: builtin_sort and insertion_sort for sorting, whitespace_tokens and word_tokens for unique words, and bm25/v1 and bm25_prf_rrf/v1 for retrieval. Give each method a unique ID."</p><fieldset><legend>"First method"</legend>{input("Method ID",a_id,false)}<label>"Type"<select aria-label="Type" prop:value=move || a_kind.get() on:change=move |e|a_kind.set(event_target_value(&e))><option value="builtin">"Built-in"</option><option value="python">"Python"</option></select></label>{textarea("Implementation ID or Python code",a_impl,4,false)}</fieldset><fieldset><legend>"Second method"</legend>{input("Method ID",b_id,false)}<label>"Type"<select aria-label="Type" prop:value=move || b_kind.get() on:change=move |e|b_kind.set(event_target_value(&e))><option value="builtin">"Built-in"</option><option value="python">"Python"</option></select></label>{textarea("Implementation ID or Python code",b_impl,4,false)}</fieldset><details><summary>"Specify more than two methods"</summary><p>"The JSON array below replaces the two methods above. Each entry needs id, kind and implementation."</p>{textarea("Methods as a JSON array",methods,8,false)}</details><fieldset><legend>"Observations to link to this plan"</legend>{move || records(&app.view.get().unwrap_or(Value::Null),"observations").into_iter().map(|v|{let id=text(&v,"id");let checked=id.clone();let changed=id.clone();view!{<label class="research-check"><input type="checkbox" value=id.clone() prop:checked=move || observation_ids.get().contains(&checked) on:change=move |e| {let yes=event_target_checked(&e);observation_ids.update(|ids|{ids.retain(|x|x!=&changed);if yes{ids.push(changed.clone());}});}/> {format!("{} · {}",text(&v,"method"),id)}</label>}}).collect_view()}</fieldset><div class="research-grid"><label>"Seed"<input type="number" required prop:value=move || seed.get() on:input=move |e|seed.set(event_target_value(&e))/></label><label>"Time limit (seconds)"<input type="number" min="1" required prop:value=move || timeout.get() on:input=move |e|timeout.set(event_target_value(&e))/></label><label>"Memory limit (MiB)"<input type="number" min="1" required prop:value=move || memory.get() on:input=move |e|memory.set(event_target_value(&e))/></label></div><button class="primary" disabled=move || app.disabled()>"Save plan"</button></form>
      {move || {let state=app.view.get().unwrap_or(Value::Null);let reviews=records(&state,"reviews"); records(&state,"plans").into_iter().map(|p|{let id=text(&p,"id");let approvals:Vec<Value>=reviews.iter().filter(|r|text(r,"kind")=="approval" && text(r,"plan_id")==id).cloned().collect();let approved=approvals.iter().any(|r|text(r,"plan_digest")==id);let id1=id.clone();let id2=id.clone();view!{<article class="research-record"><h3>"Plan "<code>{id}</code></h3><p>{format!("{} · {}",text(&p,"question"),text(&p,"profile"))}</p><details><summary>"Review the full plan and code before approval"</summary><pre>{api::pretty(&p)}</pre></details><details><summary>"Approval history for this plan"</summary>{if approvals.is_empty(){view!{<p>"No approvals recorded."</p>}.into_any()}else{approvals.into_iter().map(|r|view!{<pre>{api::pretty(&r)}</pre>}).collect_view().into_any()}}</details><p>"Approval applies only to this exact plan and its hash. Any change requires new approval. The server checks approval when the plan runs."</p><div class="actions"><button disabled=move || app.disabled() on:click=move |_|app.fire("approve",json!({"plan_id":id1}))>"Approve plan as reviewer"</button><button disabled=move || app.disabled() || !approved on:click=move |_|app.fire("execute",json!({"plan_id":id2}))>"Run approved plan"</button></div></article>}}).collect_view() }}</section>
      <section class="cell"><h2>"5. Run and verification history"</h2><p>"Verification independently recalculates metrics from saved outputs and reference answers without rerunning the candidate code."</p>{move || records(&app.view.get().unwrap_or(Value::Null),"attempts").into_iter().map(|a|{let id=text(&a,"id");let id1=id.clone();view!{<article class="research-record"><h3>"Run "<code>{id}</code></h3><p>"Plan: "<code>{text(&a,"plan_id")}</code></p><details open><summary>"Observed outputs, evaluation, timing and failures"</summary><pre>{api::pretty(&a)}</pre></details><button disabled=move || app.disabled() on:click=move |_|app.fire("replay",json!({"attempt_id":id1}))>"Recheck saved outputs"</button></article>}}).collect_view()}</section>
      <section class="cell"><h2>"Import a notebook"</h2><p>"The app treats notebooks as untrusted data and never runs their cells on import. Imported approvals cannot authorize a run. Imported evidence requires local verification and human review."</p><label>"Notebook file"<input type="file" accept=".ipynb,application/json" on:change=move |e|import_file.set(file(e))/></label><button disabled=move || app.disabled() || import_file.get().is_none() on:click=move |_| {if let Some(f)=import_file.get_untracked(){spawn_local(async move {let result=if f.size()>7_500_000.0{Err("The notebook exceeds the 7.5 MB import limit.".into())}else{api::file_text(&f).await};match result{Ok(n)=>{if app.action("import",json!({"notebook_json":n})).await{app.notice.set("Notebook records imported. Imported approvals cannot authorize code execution.".into());}},Err(e)=>app.error.set(e)}});}}>"Import records"</button><details><summary>"Import history"</summary>{move || records(&app.view.get().unwrap_or(Value::Null),"imports").into_iter().map(|v|view!{<pre>{api::pretty(&v)}</pre>}).collect_view()}</details></section>
      }.into_any() }}
    </main> }
}
