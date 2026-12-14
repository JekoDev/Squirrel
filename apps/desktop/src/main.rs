#![cfg_attr(not(test), windows_subsystem = "windows")]
mod settings;
#[cfg(test)]
mod smoke;
use settings::{Settings, allowed};
use std::{
    env, fs,
    path::{Path, PathBuf},
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget},
    window::{Window, WindowBuilder},
};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_13, ICoreWebView2Settings4};
use windows_core::{BOOL, Interface};
use wry::{
    NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows,
    WebViewExtWindows,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Workspace {
    _web: WebView,
    window: Window,
}
fn workspace<T>(
    target: &EventLoopWindowTarget<T>,
    root: &Path,
    settings: &Settings,
    visible: bool,
) -> Result<Workspace> {
    let server = settings.server.clone();
    let window = WindowBuilder::new()
        .with_title(format!("Squirrel · {server}"))
        .with_inner_size(LogicalSize::new(1330., 870.))
        .with_min_inner_size(LogicalSize::new(480., 460.))
        .with_visible(false)
        .build(target)?;
    let mut profile = WebContext::new(Some(settings.profile(root)));
    let web = WebViewBuilder::new_with_web_context(&mut profile)
        .with_incognito(!settings.remember)
        .with_hotkeys_zoom(true)
        .with_devtools(false)
        .with_browser_extensions_enabled(false)
        .with_default_context_menus(false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_navigation_handler(move |url| allowed(&server, &url))
        .build(&window)?;
    // The controller lives on this UI thread. Check the actual profile before loading any remote content.
    unsafe {
        let core = web.controller().CoreWebView2()?;
        let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
        let mut private = BOOL::default();
        profile.IsInPrivateModeEnabled(&mut private)?;
        if private.as_bool() == settings.remember {
            return Err("Unexpected WebView2 session mode".into());
        }
        let policy = core.Settings()?;
        policy.SetAreHostObjectsAllowed(false)?;
        policy.SetIsWebMessageEnabled(false)?;
        let forms = policy.cast::<ICoreWebView2Settings4>()?;
        forms.SetIsPasswordAutosaveEnabled(false)?;
        forms.SetIsGeneralAutofillEnabled(false)?;
    }
    web.zoom(f64::from(settings.zoom) / 100.)?;
    web.load_url(&settings.server)?;
    if visible {
        window.set_visible(true);
        window.set_maximized(settings.maximized);
        window.set_focus();
        web.focus()?;
    }
    Ok(Workspace { _web: web, window })
}
fn launcher_html(settings: &Settings) -> String {
    use std::fmt::Write;
    let mut icon = String::new();
    for byte in include_bytes!("../../web/public/squirrel-logo-hex-128.png") {
        write!(&mut icon, "%{byte:02X}").unwrap();
    }
    include_str!("launcher.html")
        .replace("__ICON__", &icon)
        .replace("__VALUES__", &serde_json::to_string(settings).unwrap())
}
fn setup(
    event_loop: &tao::event_loop::EventLoop<String>,
    root: &Path,
    settings: &Settings,
    visible: bool,
) -> Result<(WebView, Window)> {
    let proxy = event_loop.create_proxy();
    let launcher = WindowBuilder::new()
        .with_title("Squirrel · LeafyPaw")
        .with_visible(visible)
        .with_inner_size(LogicalSize::new(550., 675.))
        .with_min_inner_size(LogicalSize::new(395., 530.))
        .build(event_loop)?;
    let mut profile = WebContext::new(Some(root.join("launcher")));
    let initial = std::cell::Cell::new(true);
    let web = WebViewBuilder::new_with_web_context(&mut profile)
        .with_incognito(true)
        .with_devtools(false)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_navigation_handler(move |url| {
            // NavigateToString reports the embedded document as data: on the first navigation.
            initial.replace(false)
                && (url == "about:blank" || url.starts_with("data:text/html;charset=utf-8;base64,"))
        })
        .with_ipc_handler(move |request| {
            if request.uri() == "about:blank" && request.body().len() < 2048 {
                let _ = proxy.send_event(request.into_body());
            }
        })
        .with_html(launcher_html(settings))
        .build(&launcher)?;
    Ok((web, launcher))
}
fn main() -> Result<()> {
    let root =
        PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("Missing application data directory")?)
            .join("LeafyPaw")
            .join("Squirrel");
    fs::create_dir_all(&root)?;
    let file = root.join("settings.json");
    let settings = fs::read_to_string(&file)
        .ok()
        .and_then(|json| Settings::parse(&json))
        .unwrap_or_default();
    let event_loop = EventLoopBuilder::<String>::with_user_event().build();
    let (web, launcher) = setup(&event_loop, &root, &settings, true)?;
    let mut active: Option<Workspace> = None;
    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(json) if active.is_none() => {
                let Some(settings) = Settings::parse(&json) else {
                    let _ = web.evaluate_script("report('invalid')");
                    return;
                };
                let saved = serde_json::to_vec_pretty(&settings).unwrap();
                if fs::write(&file, saved).is_err() {
                    let _ = web.evaluate_script("report('failed')");
                    return;
                }
                match workspace(target, &root, &settings, true) {
                    Ok(session) => {
                        active = Some(session);
                        launcher.set_visible(false);
                    }
                    Err(_) => {
                        let _ = web.evaluate_script("report('failed')");
                    }
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == launcher.id() {
                    *flow = ControlFlow::Exit;
                } else if active.as_ref().is_some_and(|s| s.window.id() == window_id) {
                    active = None;
                    launcher.set_visible(true);
                    launcher.set_focus();
                    let _ = web.focus();
                }
            }
            _ => {}
        }
    })
}
