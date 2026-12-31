//! Same-origin authenticated experiment transport.
use serde_json::Value;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use web_sys::{RequestCredentials, RequestInit, Response};
pub async fn request(method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !matches!(method, "GET" | "POST")
        || !path.starts_with("./api/experiment/")
        || path.contains(['\r', '\n', '#'])
    {
        return Err("This request is not allowed.".into());
    }
    let window = web_sys::window().ok_or("The app window is unavailable.")?;
    let init = RequestInit::new();
    init.set_method(method);
    init.set_credentials(RequestCredentials::SameOrigin);
    let encoded = body
        .map(|v| serde_json::to_string(&v))
        .transpose()
        .map_err(|_| "Could not create the request.")?;
    if let Some(text) = &encoded {
        init.set_body(&JsValue::from_str(text));
    }
    let req = web_sys::Request::new_with_str_and_init(path, &init)
        .map_err(|_| "Could not create the request.")?;
    if encoded.is_some() {
        req.headers()
            .set("Content-Type", "application/json")
            .map_err(|_| "Could not set the request header.")?;
    }
    let response: Response = JsFuture::from(window.fetch_with_request(&req))
        .await
        .map_err(|_| "Lost connection to the server. Your run history is still saved.")?
        .dyn_into()
        .map_err(|_| "Invalid server response.")?;
    let text = JsFuture::from(
        response
            .text()
            .map_err(|_| "Could not read the response.")?,
    )
    .await
    .map_err(|_| "Could not read the response.")?
    .as_string()
    .ok_or("Expected a text response.")?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| "Reopen the app using the server’s sign-in URL.")?;
    if !response.ok() {
        return Err(value["error"]
            .as_str()
            .unwrap_or("Could not process the request.")
            .into());
    }
    Ok(value)
}
pub fn remember(id: &str) {
    if let Some(storage) = web_sys::window()
        .and_then(|w| w.local_storage().ok())
        .flatten()
    {
        let _ = storage.set_item("adapter-experiment", id);
    }
}
pub fn stored() -> String {
    web_sys::window()
        .and_then(|w| w.local_storage().ok())
        .flatten()
        .and_then(|s| s.get_item("adapter-experiment").ok())
        .flatten()
        .unwrap_or_default()
}
