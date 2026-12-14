use super::*;
use std::time::{Duration, Instant};
use tao::platform::{run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows};

#[test]
#[ignore = "run via scripts/check-desktop.mjs with a disposable Squirrel API"]
fn webview_session() -> Result<()> {
    let root = PathBuf::from(env::var("SQ_TEST_DIR")?);
    let server = env::var("SQ_TEST_URL")?;
    assert!(server.starts_with("http://127.0.0.1:"));
    assert_eq!(settings::origin(&server), Some(server.clone()));
    let mode = env::var("SQ_TEST_MODE")?;
    let remember = env::var("SQ_TEST_KEEP")? == "yes";
    let settings = Settings {
        server,
        remember,
        zoom: 110,
        maximized: false,
    };
    let mut event_loop = EventLoopBuilder::<String>::with_user_event()
        .with_any_thread(true)
        .build();
    let (web, _window) = setup(&event_loop, &root, &settings, false)?;
    let proxy = event_loop.create_proxy();
    let mut session = None;
    let mut done = String::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut next = Instant::now();
    let script = include_str!("smoke.js")
        .replace("__MODE__", &serde_json::to_string(&mode)?)
        .replace(
            "__PASS__",
            &serde_json::to_string(&env::var("SQ_TEST_PASS")?)?,
        );
    event_loop.run_return(|event,target,flow|{
        *flow=ControlFlow::WaitUntil(next);
        if Instant::now()>deadline{
            done=if session.is_some(){"workspace timeout"}else{"launcher timeout"}.into();
            *flow=ControlFlow::Exit;
            return;
        }
        match event{
            Event::UserEvent(json) if session.is_none()=>{
                if Settings::parse(&json)!=Some(settings.clone()){
                    done="invalid settings".into();*flow=ControlFlow::Exit;return;
                }
                match workspace(target,&root,&settings,false){
                    Ok(view)=>session=Some(view),
                    Err(err)=>{done=err.to_string();*flow=ControlFlow::Exit;}
                }
            }
            Event::UserEvent(json) if json.starts_with("result:")=>{
                done=json;*flow=ControlFlow::Exit;
            }
            Event::MainEventsCleared if Instant::now()>=next=>{
                next=Instant::now()+Duration::from_millis(150);
                *flow=ControlFlow::WaitUntil(next);
                if let Some(active)=&session{
                    let sender=proxy.clone();
                    let _=active._web.evaluate_script_with_callback(&script,move|json|{
                        if json.starts_with('"') {let _=sender.send_event(format!("result:{json}"));}
                    });
                }else{
                    let _=web.evaluate_script("if(document.querySelector('img')?.naturalWidth && !window.sent){window.sent=true;document.querySelector('form').requestSubmit()}");
                }
            }
            _=>{}
        }
    });
    assert_eq!(done, r#"result:"ok""#);
    Ok(())
}
