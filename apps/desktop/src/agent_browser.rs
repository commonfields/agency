//! The server browser, drawn with native controls and bounded JPEG frames.
use crate::{
    api::{enc, ApiError, ApiResult, Client},
    logos::Logo,
    state::App,
};
use rune::{TextEdit, Tx};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

/// Local-only scenes for checking the native panel without a live account.
pub fn fixture(s: &mut App) {
    crate::fixtures::agent(s);
    s.side.open = true;
    s.side.for_item = false;
    s.side.items.push(crate::side::SideTab::AgentBrowser);
    s.side.front = crate::side::SideTab::AgentBrowser;
    s.adopt_side();
    s.agent_browser.business = s.active.clone();
    s.agent_browser.selected = Some("12345678".into());
    s.agent_browser.state = Some(serde_json::from_value(json!({
        "sessionId":"00000000-0000-4000-8000-000000000001","current":"12345678",
        "tabs":[{"sessionId":"00000000-0000-4000-8000-000000000001","tabId":"12345678","generation":1,"url":"https://example.com","title":"Example Domain","owner":"agent","viewport":{"width":1280,"height":800},"dialog":null}],
        "actions":[{"id":"00000000-0000-4000-8000-000000000002","hash":"fixture","status":"PENDING","available":true,"name":"Click a page link","input":{"action":"click","ref":"p1-e3"},"url":"https://example.com","tabId":"12345678"}],
        "recordings":[{"id":"fixture-recording","durationMs":12000,"sizeBytes":1250000}]
    })).expect("browser fixture"));
}

pub fn fixture_human(s: &mut App) {
    fixture(s);
    if let Some(tab) = s
        .agent_browser
        .state
        .as_mut()
        .and_then(|state| state.tabs.first_mut())
    {
        tab.owner = "person".into();
        tab.dialog = Some(Dialog {
            kind: "prompt".into(),
            message: "Enter the report name".into(),
        });
    }
}

pub fn fixture_continue(s: &mut App) {
    fixture(s);
    if let Some(action) = s
        .agent_browser
        .state
        .as_mut()
        .and_then(|state| state.actions.first_mut())
    {
        action.can_continue = true;
        action.source_conversation_id = Some("00000000-0000-4000-8000-000000000004".into());
        action.continuation_title = Some("Check the signup page".into());
    }
}
pub fn fixture_waiting_continuation(s: &mut App) {
    fixture_continue(s);
    if let Some(action) = s
        .agent_browser
        .state
        .as_mut()
        .and_then(|state| state.actions.first_mut())
    {
        action.status = "QUEUED".into();
        action.continuation_status = Some("WAITING".into());
    }
}

pub fn fixture_import(s:&mut App) {
    fixture_human(s);
    if let Some(tab)=s.agent_browser.state.as_mut().and_then(|state|state.tabs.first_mut()){tab.dialog=None;}
    s.agent_browser.import_profiles=Some(vec![crate::browser_import::fixture_profile()]);
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub tab_id: String,
    pub session_id: String,
    pub generation: u64,
    pub url: String,
    pub title: String,
    pub owner: String,
    pub viewport: Viewport,
    pub dialog: Option<Dialog>,
}
#[derive(Clone, Deserialize)]
pub struct Dialog {
    #[serde(rename = "type")]
    pub kind: String,
    pub message: String,
}
#[derive(Clone, Copy, Deserialize)]
pub struct Viewport {
    pub width: f32,
    pub height: f32,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: String,
    pub hash: String,
    pub status: String,
    pub available: bool,
    #[serde(default)]
    pub can_continue: bool,
    pub source_conversation_id: Option<String>,
    pub continuation_title: Option<String>,
    pub continuation_status: Option<String>,
    pub continuation_reason: Option<String>,
    pub name: Option<String>,
    pub input: Option<Value>,
    pub url: Option<String>,
    pub tab_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub session_id: Option<String>,
    pub current: Option<String>,
    pub tabs: Vec<Tab>,
    pub actions: Vec<Action>,
    #[serde(default)]
    pub recordings: Vec<Recording>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub id: String,
    pub duration_ms: u64,
    pub size_bytes: u64,
}
#[derive(Deserialize)]
struct Wire {
    #[serde(flatten)]
    status: Status,
    frame: Option<Frame>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Frame {
    image: String,
    session_id: String,
    tab_id: String,
    generation: u64,
    viewport: Viewport,
}
pub struct Snapshot {
    pub status: Status,
    pub image: Option<(u32, u32, Vec<u8>, FrameInfo)>,
}
#[derive(Clone)]
pub struct FrameInfo {
    pub session_id: String,
    pub tab_id: String,
    pub generation: u64,
    pub viewport: Viewport,
}
pub struct Picture {
    pub image: Logo,
    pub info: FrameInfo,
    pub at: Instant,
}
pub struct Browser {
    pub business: Option<String>,
    pub selected: Option<String>,
    pub pending: Option<String>,
    pub state: Option<Status>,
    pub picture: Option<Picture>,
    pub error: Option<String>,
    pub address: TextEdit,
    pub private_input: TextEdit,
    pub read_at: Instant,
    pub sending: bool,
    pub remove_recording: Option<String>,
    pub import_profiles: Option<Vec<crate::browser_import::Profile>>,
    pub import_request: Option<String>,
}
impl Default for Browser {
    fn default() -> Self {
        Self {
            business: None,
            selected: None,
            pending: None,
            state: None,
            picture: None,
            error: None,
            address: TextEdit::new(""),
            private_input: TextEdit::new("").secure(),
            read_at: Instant::now() - Duration::from_secs(10),
            sending: false,
            remove_recording: None,
            import_profiles: None,
            import_request: None,
        }
    }
}
impl Client {
    pub fn agent_browser_snapshot(
        &self,
        business: &str,
        selected: Option<&str>,
    ) -> ApiResult<Snapshot> {
        use base64::Engine;
        let mut path = format!("/api/businesses/{}/browser?image=1", enc(business));
        if let Some(tab) = selected {
            path.push_str(&format!("&tab={}", enc(tab)));
        }
        let mut wire: Wire = self.get(&path)?;
        let image = if let Some(frame) = wire.frame.take() {
            if frame.image.len() > 1_400_000
                || wire.status.session_id.as_deref() != Some(frame.session_id.as_str())
                || !wire.status.tabs.iter().any(|t| t.tab_id == frame.tab_id)
            {
                return Err(ApiError::Decode("Browser frame scope is invalid".into()));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(frame.image)
                .map_err(|_| ApiError::Decode("Browser frame is invalid".into()))?;
            let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
                .with_guessed_format()
                .map_err(|_| ApiError::Decode("Browser frame is invalid".into()))?;
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(1280);
            limits.max_image_height = Some(900);
            limits.max_alloc = Some(8_000_000);
            reader.limits(limits);
            let decoded = reader
                .decode()
                .map_err(|_| ApiError::Decode("Browser frame is too large or invalid".into()))?
                .into_rgba8();
            let (w, h) = decoded.dimensions();
            Some((
                w,
                h,
                decoded.into_raw(),
                FrameInfo {
                    session_id: frame.session_id,
                    tab_id: frame.tab_id,
                    generation: frame.generation,
                    viewport: frame.viewport,
                },
            ))
        } else {
            None
        };
        Ok(Snapshot {
            status: wire.status,
            image,
        })
    }
    pub fn agent_browser_command(&self, business: &str, command: Value) -> ApiResult<()> {
        let response = self.post::<Value>(
            &format!("/api/businesses/{}/browser/commands", enc(business)),
            json!({"id":crate::api::uuid(),"command":command}),
        )?;
        if response["tool"]["data"]["refused"].as_str() == Some("MAX_TABS") {
            return Err(ApiError::Decode(
                "Close an unused tab before opening another one.".into(),
            ));
        }
        if response["tool"]["data"]["refused"].is_string()
            || matches!(
                response["status"].as_str(),
                Some("UNKNOWN" | "STALE" | "EXPIRED")
            )
        {
            return Err(ApiError::Decode("The browser request was not confirmed. Refresh the current page before trying again.".into()));
        }
        Ok(())
    }
}
/// A Fit image can have empty margins. Clicks there never hit the remote page.
pub fn remote_point(x: f32, y: f32, w: f32, h: f32, viewport: Viewport) -> Option<(f32, f32)> {
    if ![x, y, w, h, viewport.width, viewport.height]
        .iter()
        .all(|v| v.is_finite())
        || w <= 0.0
        || h <= 0.0
        || viewport.width <= 0.0
        || viewport.height <= 0.0
    {
        return None;
    }
    let scale = (w / viewport.width).min(h / viewport.height);
    let dw = viewport.width * scale;
    let dh = viewport.height * scale;
    let ox = (w - dw) / 2.0;
    let oy = (h - dh) / 2.0;
    if x < ox || y < oy || x >= ox + dw || y >= oy + dh {
        return None;
    }
    Some(((x - ox) / scale, (y - oy) / scale))
}
impl App {
    pub fn poll_agent_browser(&mut self, tx: &mut Tx) {
        if !self.side_shown() || self.side_tab() != crate::side::SideTab::AgentBrowser {
            return;
        }
        let Some(business) = self.active.clone().filter(|_| !self.general) else {
            return;
        };
        if self.agent_browser.business.as_deref() != Some(&business) {
            self.agent_browser = Browser::default();
            self.agent_browser.business = Some(business.clone());
        }
        if self.agent_browser.pending.is_none()
            && self.agent_browser.read_at.elapsed() >= Duration::from_millis(900)
        {
            self.refresh_agent_browser();
        }
        tx.wake_after(Duration::from_millis(900));
    }
    pub fn refresh_agent_browser(&mut self) {
        let Some(business) = self.active.clone().filter(|_| !self.general) else {
            return;
        };
        if self.agent_browser.pending.is_some() {
            return;
        }
        if self.agent_browser.business.as_deref() != Some(&business) {
            self.agent_browser = Browser::default();
            self.agent_browser.business = Some(business.clone());
        }
        let id = crate::api::uuid();
        self.agent_browser.pending = Some(id.clone());
        self.agent_browser.read_at = Instant::now();
        self.net
            .agent_browser_snapshot(business, id, self.agent_browser.selected.clone());
    }
    pub fn send_browser_command(&mut self, command: Value) {
        let Some(business) = self.active.clone().filter(|_| !self.general) else {
            return;
        };
        if self.agent_browser.sending || self.agent_browser.business.as_deref() != Some(&business) {
            return;
        }
        let id = crate::api::uuid();
        self.agent_browser.pending = Some(id.clone());
        self.agent_browser.sending = true;
        self.agent_browser.error = None;
        self.net
            .agent_browser_command(business, id, self.agent_browser.selected.clone(), command);
    }
    pub fn browser_input(&mut self, input: Value) {
        let Some(info) = self.agent_browser.picture.as_ref().map(|p| p.info.clone()) else {
            return;
        };
        let person = self.agent_browser.state.as_ref().is_some_and(|s| {
            s.tabs
                .iter()
                .any(|t| t.tab_id == info.tab_id && t.owner == "person")
        });
        if !person {
            return;
        }
        self.send_browser_command(json!({"kind":"INPUT","sessionId":info.session_id,"tabId":info.tab_id,"generation":info.generation,"input":input}));
    }
    pub fn browser_type_private(&mut self) {
        let text = self.agent_browser.private_input.text.clone();
        if text.is_empty() {
            return;
        }
        self.agent_browser.private_input.replace_text("");
        self.browser_input(json!({"kind":"type","text":text}));
    }
    pub fn apply_browser_snapshot(
        &mut self,
        business: String,
        id: String,
        result: ApiResult<Snapshot>,
    ) {
        if self.active.as_deref() != Some(business.as_str())
            || self.agent_browser.business.as_deref() != Some(business.as_str())
            || self.agent_browser.pending.as_deref() != Some(id.as_str())
        {
            return;
        }
        let imported=self.agent_browser.import_request.as_deref()==Some(id.as_str());
        self.agent_browser.import_request=None;
        let sending = self.agent_browser.sending;
        self.agent_browser.pending = None;
        self.agent_browser.sending = false;
        self.agent_browser.read_at = Instant::now();
        match self.failed(result) {
            Ok(snapshot) => {
                if imported{self.notice=Some("Browser sign-in copied. Refresh the page, then hand control back when ready.".into());}
                if !snapshot
                    .status
                    .tabs
                    .iter()
                    .any(|tab| Some(tab.tab_id.as_str()) == self.agent_browser.selected.as_deref())
                {
                    self.agent_browser.selected = snapshot
                        .status
                        .current
                        .clone()
                        .filter(|id| snapshot.status.tabs.iter().any(|tab| tab.tab_id == *id))
                        .or_else(|| snapshot.status.tabs.first().map(|tab| tab.tab_id.clone()));
                }
                if let Some((w, h, rgba, info)) = snapshot.image {
                    self.agent_browser.selected = Some(info.tab_id.clone());
                    if let Some(picture) = &mut self.agent_browser.picture {
                        if let Some(pixels) = picture.image.pixels() {
                            pixels.set(w, h, rgba);
                        }
                        picture.info = info;
                        picture.at = Instant::now();
                    } else {
                        self.agent_browser.picture = Some(Picture {
                            image: Logo::new(None, w, h, rgba),
                            info,
                            at: Instant::now(),
                        });
                    }
                } else {
                    self.agent_browser.picture = None;
                }
                self.agent_browser.error = None;
                self.agent_browser.state = Some(snapshot.status);
            }
            Err(error) => {
                self.agent_browser.error = Some(if sending {
                    "The action may have run. Review the refreshed page before trying again.".into()
                } else if error.is_empty() {
                    "This browser session is unavailable.".into()
                } else {
                    error
                });
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn click_mapping_refuses_empty_margins() {
        let v = Viewport {
            width: 1280.0,
            height: 800.0,
        };
        assert_eq!(
            remote_point(320.0, 200.0, 640.0, 400.0, v),
            Some((640.0, 400.0))
        );
        assert_eq!(remote_point(0.0, 0.0, 640.0, 640.0, v), None);
        assert_eq!(
            remote_point(320.0, 320.0, 640.0, 640.0, v),
            Some((640.0, 400.0))
        );
        assert_eq!(remote_point(f32::NAN, 0.0, 640.0, 400.0, v), None);
    }
    #[cfg(unix)]
    #[test]
    fn saves_private_video_without_following_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir =
            std::env::temp_dir().join(format!("openrecord-recording-test-{}", crate::api::uuid()));
        std::fs::create_dir(&dir).unwrap();
        let target = dir.join("video.webm");
        write_recording(&target, b"first").unwrap();
        write_recording(&target, b"second").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"second");
        assert_eq!(
            std::fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let link = dir.join("linked.webm");
        symlink(&target, &link).unwrap();
        assert!(write_recording(&link, b"changed").is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"second");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

impl App {
    pub fn browser_import_read_failed(&mut self,business:String,request:String,message:String){
        if self.active.as_deref()==Some(business.as_str()) && self.agent_browser.business.as_deref()==Some(business.as_str()) && self.agent_browser.pending.as_deref()==Some(request.as_str()){
            self.agent_browser.pending=None;self.agent_browser.import_request=None;self.agent_browser.sending=false;self.notice=Some(message.clone());self.agent_browser.error=Some(message);
        }
    }
    pub fn show_browser_import(&mut self) {
        self.agent_browser.import_profiles=Some(crate::browser_import::profiles());
    }
    pub fn import_browser_profile(&mut self,profile:crate::browser_import::Profile) {
        let Some(tab)=self.agent_browser.state.as_ref().filter(|state|state.tabs.len()==1).and_then(|state|state.tabs.iter().find(|tab|Some(tab.tab_id.as_str())==self.agent_browser.selected.as_deref())).filter(|tab|tab.owner=="person" && tab.dialog.is_none()).cloned() else{return};
        let Some(business)=self.active.clone().filter(|_|!self.general)else{return};
        if self.agent_browser.sending{return;}
        let Ok(url)=url::Url::parse(&tab.url)else{return};
        if url.scheme()!="https"{self.agent_browser.error=Some("Open an HTTPS website before importing a sign-in.".into());return;}
        self.agent_browser.import_profiles=None;
        self.agent_browser.error=None;
        self.agent_browser.sending=true;
        let request=crate::api::uuid();self.agent_browser.pending=Some(request.clone());self.agent_browser.import_request=Some(request.clone());
        self.net.import_browser_profile(business,request,tab,profile,url.origin().ascii_serialization());
    }
    pub fn save_browser_recording(&mut self, recording: String, tx: &mut Tx) {
        let Some(business) = self.active.clone().filter(|_| !self.general) else {
            return;
        };
        let options = rune::FileDialogOptions {
            title: "Save private browser recording".into(),
            file_name: Some("OpenRecord-browser.webm".into()),
            ..Default::default()
        }
        .filter("WebM video", &["webm"]);
        tx.save_file(options, move |s: &mut App, result, _tx| {
            if s.active.as_deref() != Some(business.as_str())
                || s.agent_browser.business.as_deref() != Some(business.as_str())
            {
                return;
            }
            match result {
                Ok(Some(path)) => s.net.save_browser_recording(business, recording, path),
                Ok(None) => {}
                Err(_) => s.notice = Some("The save dialog could not open.".into()),
            }
        });
    }
}
pub fn write_recording(path: &std::path::Path, bytes: &[u8]) -> ApiResult<()> {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let failed = || {
        ApiError::Decode("The recording could not be saved. Choose another file location.".into())
    };
    if std::fs::symlink_metadata(path)
        .is_ok_and(|stat| stat.file_type().is_symlink() || !stat.is_file())
    {
        return Err(failed());
    }
    let Some(parent) = path.parent() else {
        return Err(failed());
    };
    let temporary = parent.join(format!(".openrecord-recording-{}.part", crate::api::uuid()));
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let _cleanup = Cleanup(temporary.clone());
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temporary).map_err(|_| failed())?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| failed())?;
    drop(file);
    std::fs::rename(&temporary, path).map_err(|_| failed())?;
    Ok(())
}
