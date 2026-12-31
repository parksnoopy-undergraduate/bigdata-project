//! Same-origin DSH transport; the UI never receives provider credentials.

use base64::{Engine, engine::general_purpose::STANDARD};
use js_sys::{Array, Uint8Array};
use serde_json::Value;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use web_sys::{
    Blob, BlobPropertyBag, HtmlAnchorElement, RequestCredentials, RequestInit, Response,
};

pub fn pretty(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_owned();
    }
    serde_json::to_string_pretty(value).unwrap_or_default()
}

pub async fn request(method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !matches!(method, "GET" | "POST")
        || !(path.starts_with("/api/research/") || path.starts_with("./api/research/"))
        || path.contains(['\r', '\n', '#'])
    {
        return Err("This research request is not allowed.".into());
    }
    let window = web_sys::window().ok_or("The app window is unavailable.")?;
    let init = RequestInit::new();
    init.set_method(method);
    init.set_credentials(RequestCredentials::SameOrigin);
    let encoded = body
        .map(|value| serde_json::to_string(&value))
        .transpose()
        .map_err(|_| "Could not convert the request to JSON.")?;
    if let Some(text) = &encoded {
        if text.len() > 8_000_000 {
            return Err("The request exceeds the 8 MB limit.".into());
        }
        init.set_body(&JsValue::from_str(text));
    }
    let request = web_sys::Request::new_with_str_and_init(path, &init)
        .map_err(|_| "Could not create the request.")?;
    if encoded.is_some() {
        request
            .headers()
            .set("Content-Type", "application/json")
            .map_err(|_| "Could not set the JSON request header.")?;
    }
    let response: Response = JsFuture::from(window.fetch_with_request(&request))
        .await
        .map_err(
            |_| "Cannot connect to the server. Check your connection and refresh the run status.",
        )?
        .dyn_into()
        .map_err(|_| "Could not verify the server response.")?;
    let status = response.status();
    let text = JsFuture::from(
        response
            .text()
            .map_err(|_| "Could not read the response.")?,
    )
    .await
    .map_err(|_| "Could not read the response.")?
    .as_string()
    .ok_or("Expected a text response.")?;
    let result: Value = serde_json::from_str(&text).map_err(|_| {
        if status == 401 {
            "Reopen the app using the server’s sign-in URL."
        } else {
            "The research server did not return JSON."
        }
    })?;
    if !response.ok() {
        let fallback = if status == 401 {
            "Reopen the app using the server’s sign-in URL."
        } else if status == 409 {
            "Another change was saved first. Refresh the status and review the latest changes."
        } else {
            "Could not process the research request."
        };
        let message = result
            .get("message")
            .or_else(|| result.get("error"))
            .and_then(Value::as_str)
            .unwrap_or(fallback);
        return Err(format!("{status}: {message}"));
    }
    Ok(result)
}

pub fn stored(key: &str) -> Option<String> {
    web_sys::window()?
        .local_storage()
        .ok()??
        .get_item(key)
        .ok()?
}

pub fn remember(key: &str, value: &str) -> Result<(), String> {
    web_sys::window()
        .ok_or("The app window is unavailable.")?
        .local_storage()
        .map_err(|_| "Browser storage is unavailable.")?
        .ok_or("Browser storage is unavailable.")?
        .set_item(key, value)
        .map_err(|_| "Could not save the session in this browser.".into())
}

pub fn download(name: &str, body: &str) -> Result<(), String> {
    let parts = Array::new();
    parts.push(&JsValue::from_str(body));
    let options = BlobPropertyBag::new();
    options.set_type(if name.ends_with(".ipynb") {
        "application/x-ipynb+json"
    } else {
        "application/json"
    });
    let blob = Blob::new_with_str_sequence_and_options(&parts, &options)
        .map_err(|_| "Could not create the download file.")?;
    let url = web_sys::Url::create_object_url_with_blob(&blob)
        .map_err(|_| "Could not create the download URL.")?;
    let result = (|| {
        let doc = web_sys::window()
            .ok_or("The app window is unavailable.")?
            .document()
            .ok_or("The app document is unavailable.")?;
        let link: HtmlAnchorElement = doc
            .create_element("a")
            .map_err(|_| "Could not create the download link.")?
            .dyn_into()
            .map_err(|_| "Invalid download link.")?;
        link.set_href(&url);
        link.set_download(name);
        let body = doc.body().ok_or("The app document is unavailable.")?;
        body.append_child(&link)
            .map_err(|_| "Could not add the download link.")?;
        link.click();
        link.remove();
        Ok(())
    })();
    let timer = gloo_timers::callback::Timeout::new(1500, move || {
        let _ = web_sys::Url::revoke_object_url(&url);
    });
    timer.forget();
    result
}

pub async fn file_text(file: &web_sys::File) -> Result<String, String> {
    if file.size() > 7_500_000.0 {
        return Err("The file exceeds the 7.5 MB import limit.".into());
    }
    JsFuture::from(file.text())
        .await
        .map_err(|_| "Could not read the file.")?
        .as_string()
        .ok_or_else(|| "Expected a text file.".into())
}

pub async fn file_base64(file: &web_sys::File) -> Result<String, String> {
    if file.size() > 2_000_000.0 {
        return Err("The source exceeds the 2 MB limit.".into());
    }
    let buffer = JsFuture::from(file.array_buffer())
        .await
        .map_err(|_| "Could not read the file.")?;
    Ok(STANDARD.encode(Uint8Array::new(&buffer).to_vec()))
}
