use super::{display, items, pair, request, text};
use leptos::prelude::*;
use serde_json::Value;
use std::collections::HashMap;
use wasm_bindgen_futures::spawn_local;

// Resolve only the declared column, in reading order. Never dispatch server-provided actions.
fn findings(run: &Value) -> Option<Vec<&Value>> {
    let review = &run["review"];
    let [create, update] = review["messages"].as_array()?.as_slice() else {
        return None;
    };
    let surface = &create["createSurface"];
    let patch = &update["updateComponents"];
    if create["version"] != "v0.9"
        || update["version"] != "v0.9"
        || surface["surfaceId"] != format!("{}-{}", run["id"].as_str()?, run["revision"].as_u64()?)
        || surface["catalogId"] != "urn:bigdata-project:research-review:1"
        || surface["surfaceId"] != patch["surfaceId"]
        || review["digest"].as_str()?.is_empty()
        || run["plan_sha256"].as_str()?.is_empty()
        || !review["ready"].is_boolean()
    {
        return None;
    }
    let mut components = HashMap::new();
    for item in patch["components"].as_array()? {
        let id = item["id"].as_str()?;
        if id.is_empty() || components.insert(id, item).is_some() {
            return None;
        }
    }
    let root = components.remove("root")?;
    if root["component"] != "Column" {
        return None;
    }
    root["children"]
        .as_array()?
        .iter()
        .map(|id| {
            let item = components.remove(id.as_str()?)?;
            (item["component"] == "EvidenceReview"
                && matches!(item["level"].as_str()?, "ask" | "block" | "info")
                && !item["title"].as_str()?.is_empty()
                && !item["detail"].as_str()?.is_empty()
                && (item["decision"].is_null()
                    || item["decision"] == "adapt"
                    || item["decision"] == "hold"))
                .then_some(item)
        })
        .collect()
}

pub(super) fn ready(run: &Value) -> bool {
    run["review"]["ready"] == true
        && findings(run).is_some_and(|rows| {
            rows.iter().all(|row| {
                row["level"] == "info" || (row["level"] == "ask" && row["decision"] == "adapt")
            })
        })
}

// Host finding IDs consist of a plan path followed by the check name.
// Only resolve known plan fields; the source excerpt is validated by the host.
fn extraction(study: &Value, item: &Value) -> Option<String> {
    let field = item["field"].as_str().or_else(|| {
        item["id"]
            .as_str()?
            .rsplit_once('.')
            .map(|(field, _)| field)
    })?;
    let parts: Vec<_> = field.split('.').collect();
    let index = |part: &str| part.parse::<usize>().ok();
    let condition = |c: &Value| -> Option<String> {
        let name = c["name"].as_str()?;
        let value = if c["value"].is_null() {
            text(c, "state").replace('_', " ")
        } else {
            display(&c["value"])
        };
        Some(format!("{name}: {value}"))
    };
    match parts.as_slice() {
        ["claims", i] => study["claims"][index(i)?]["text"]
            .as_str()
            .map(str::to_owned),
        ["conditions", i] => condition(&study["conditions"][index(i)?]),
        ["methods", i] => study["methods"][index(i)?]["name"]
            .as_str()
            .map(str::to_owned),
        ["methods", i, "parameters", j] => {
            let method = &study["methods"][index(i)?];
            Some(format!(
                "{} · {}",
                text(method, "name"),
                condition(&method["parameters"][index(j)?])?
            ))
        }
        ["reported_results", i] => {
            let r = study["reported_results"].get(index(i)?)?;
            Some(format!(
                "{} · {}: {} {} · {}",
                text(r, "method"),
                text(r, "metric"),
                display(&r["value"]),
                text(r, "unit"),
                text(r, "context")
            ))
        }
        _ => None,
    }
}

fn comparison_item(item: Value) -> impl IntoView {
    let quote = &item["evidence"];
    let show = quote["quote"].is_string() || item["extracted"].is_string();
    let detail = text(&item, "detail");
    let reason = if item["extracted"].is_string()
        && detail.ends_with(": Verify that this value applies to the same method and condition.")
    {
        "Does the paper give this setting for the same method?".to_owned()
    } else {
        detail
    };
    view! {
        <h3 data-finding=text(&item,"id")>{text(&item,"title")}</h3>
        <p class="check-reason"><paper-math data-text=reason></paper-math></p>
        {show.then(||pair(quote,view!{
            <p><paper-math data-text=item["extracted"].as_str().unwrap_or("No matching extraction is available.").to_owned()></paper-math></p>
        }))}
    }
}

pub(super) fn panel(
    run: &Value,
    busy: RwSignal<bool>,
    decide: impl Fn(String, &'static str) + Copy + Send + Sync + 'static,
) -> AnyView {
    let Some(rows) = findings(run) else {
        return view! {<p role="status">"The experiment can’t start because the review details are unavailable."</p>}.into_any();
    };
    let blocked = rows.iter().any(|row| row["level"] == "block");
    let pending = rows
        .iter()
        .position(|row| row["level"] == "ask" && row["decision"] != "adapt");
    let explain = run["status"] == "planned" && !blocked && pending.is_some();
    let focus = rows
        .iter()
        .position(|row| row["level"] == "block")
        .or(pending);
    let mut first_page = 0;
    let mut entries = Vec::new();
    for (index, row) in rows.into_iter().enumerate() {
        if focus == Some(index) {
            first_page = entries.len();
        }
        let held = row["decision"] == "hold";
        let actionable = explain && pending == Some(index);
        let label = match row["level"].as_str() {
            Some("block") => "Run blocked",
            Some("info") => "Note",
            _ if held => "On hold",
            _ if row["decision"] == "adapt" => "Reviewed · exploratory use only",
            _ if actionable => "Decision required",
            _ => "Pending · preview only",
        };
        let mut first = row.clone();
        let related = items(&first["related"].take());
        let count = related.len() + 1;
        let start = entries.len() + 1;
        for mut item in std::iter::once(first).chain(related) {
            if let Some(value) = extraction(&run["study"], &item) {
                item["extracted"] = Value::String(value);
            }
            entries.push((
                index,
                text(row, "id"),
                label,
                actionable,
                held,
                start,
                count,
                item,
            ));
        }
    }
    let total = entries.len();
    let position = RwSignal::new(first_page);
    view! {
        <div class="adaptation" aria-live="polite">
            <div class="review-heading"><h2>"Review evidence"</h2>
            {explain.then(||view!{<strong>{format!("Decisions left: {}",display(&run["review"]["remaining"]))}</strong>})}</div>
            {move||entries.get(position.get()).cloned().map(|(index,id,label,actionable,held,start,count,item)| {
                let hold_id = id.clone();
                view! {
                    <div class="finding" data-group=index>
                        <div class="review-step"><strong>{label}</strong>
                            <div class="pager" role="group" aria-label="Review items">
                                <button aria-label="Previous review item" disabled=move||busy.get()||position.get()==0 on:click=move |_|position.update(|i|*i=i.saturating_sub(1))>"← Prev"</button>
                                <output>{format!("{} / {total}",position.get()+1)}</output>
                                <button aria-label="Next review item" disabled=move||busy.get()||position.get()+1==total on:click=move |_|position.update(|i|*i=(*i+1).min(total-1))>"Next →"</button>
                            </div>
                        </div>
                        {comparison_item(item)}
                        {actionable.then(move || view! {
                            <p class="decision-scope">{if count==1 {"Applies to this item.".to_string()}else{format!("Applies to items {start}–{}.",start+count-1)}} " Continue excludes unsupported claims. Pause blocks approval. Neither starts training."</p>
                            <div class="actions">
                                <button class="primary" type="button" disabled=move||busy.get() on:click=move |_|decide(id.clone(),"adapt")>"Exclude claims & continue"</button>
                                {(!held).then(move ||view! {
                                    <button type="button" disabled=move||busy.get() on:click=move |_|decide(hold_id.clone(),"hold")>"Pause for review"</button>
                                })}
                            </div>
                        })}
                    </div>
                }
            })}
            {(!explain).then(||view!{<p role="status">{if ready(run) {"Evidence review complete."} else {"The experiment can’t start until the review is complete."}}</p>})}
        </div>
    }.into_any()
}

pub(super) fn reported(value: &Value) -> impl IntoView + use<> {
    let rows = items(value);
    if rows.is_empty() {
        return view! {<p class="muted">"No numerical results were extracted from the paper."</p>}
            .into_any();
    }
    let (pager, rows) = super::paged(rows, "reported results", 1);
    view! {
        {pager}{move||rows().into_iter().map(|row|pair(&row["evidence"],view!{
            <h3>{text(&row,"method")}</h3>
            <p><strong>{text(&row,"metric")}" · "{display(&row["value"])}" "{text(&row,"unit")}</strong></p>
            <p><paper-math data-text=text(&row,"context")></paper-math></p>
        })).collect_view()}
    }.into_any()
}

pub(super) fn sensitivity(value: &Value) -> impl IntoView + use<> {
    let rows = items(value);
    (!rows.is_empty()).then(move || view! {
        <details><summary>"Sensitivity to stricter controls"</summary>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Measured differences and sign reversals by condition">
            <table><thead><tr><th>"Method · Metric"</th><th>"Condition · Control"</th><th>"Difference under original conditions"</th><th>"Difference under stricter controls"</th><th>"Sign reversal"</th></tr></thead>
            <tbody>{rows.into_iter().map(|row| {
                let flipped = row["reversed"] == true;

                view!{
                    <tr class:reversed=flipped><th scope="row">{text(&row,"method")}<br/>{text(&row,"metric")}</th>
                    <td>{text(&row,"variant")}<br/>{text(&row,"controlled")}</td><td>{display(&row["paper_delta"])}</td>
                    <td>{display(&row["strict_delta"])}</td><td>{if flipped {"Yes"} else {"No"}}</td></tr>
                }
            }).collect_view()}</tbody></table>
        </div></details>
    })
}

pub(super) fn comparison(current: String, history: Vec<Value>) -> impl IntoView {
    let options = history
        .into_iter()
        .filter(|run| run["id"] != current && run["comparable"] == true)
        .collect::<Vec<_>>();
    let report = RwSignal::new(Value::Null);
    let generation = RwSignal::new(0_u64);
    let change = move |event| {
        let other = event_target_value(&event);
        generation.update(|n| *n += 1);
        let ticket = generation.get_untracked();
        report.set(Value::Null);
        if other.is_empty() || other == current {
            return;
        }
        let path = format!(
            "./api/experiment/compare?id={}&other={}",
            js_sys::encode_uri_component(&current),
            js_sys::encode_uri_component(&other)
        );
        report.set(Value::String("Comparing…".into()));
        spawn_local(async move {
            let result = request("GET", &path, None).await;
            if generation.try_get_untracked() == Some(ticket) {
                report.set(result.unwrap_or_else(Value::String));
            }
        });
    };
    (!options.is_empty()).then(move ||view!{
        <section><h2>"Compare results reported in the papers"</h2>
            <label for="other-study">"Compare the current study with"</label>
            <select id="other-study" on:change=change><option value="">"Select another study"</option>
                {options.into_iter().map(|v|view!{<option value=text(&v,"id")>{text(&v,"title")}" · "{text(&v,"created")}</option>}).collect_view()}
            </select>
            <div role="status">{move || {
                let data=report.get();
                if !data.is_object() {return data.as_str().unwrap_or_default().to_owned().into_any();}
                let reasons=items(&data["reasons"]);
                view!{
                    <p><strong>"Direct comparison · "</strong>{text(&data,"direct")}</p>
                    <p><strong>"Retesting · "</strong>{text(&data,"retest")}</p>
                    {(!reasons.is_empty()).then(move ||view!{<ul>{reasons.into_iter().map(|r|view!{<li>{display(&r)}</li>}).collect_view()}</ul>})}
                }.into_any()
            }}</div>
        </section>
    })
}
