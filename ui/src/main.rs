//! Evidence-linked, paper-agnostic comparison application.
mod study;
mod transport;

fn main() {
    leptos::mount::mount_to_body(study::study);
    if let Some(window) = web_sys::window()
        && let Ok(ipc) = js_sys::Reflect::get(&window, &wasm_bindgen::JsValue::from_str("ipc"))
        && let Ok(post) =
            js_sys::Reflect::get(&ipc, &wasm_bindgen::JsValue::from_str("postMessage"))
        && let Some(post) = wasm_bindgen::JsCast::dyn_ref::<js_sys::Function>(&post)
    {
        let _ = post.call1(&ipc, &wasm_bindgen::JsValue::from_str("research-ui-ready"));
    }
}
