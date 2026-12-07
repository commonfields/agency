//! Authenticated artifacts. The native renderer never receives a session or preview token.
use crate::api::{ApiResult, Client, enc};
use crate::state::{App, Load};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub kind: String,
    pub format: String,
    pub content: String,
    #[serde(skip)]
    pub preview_html: String,
    pub version: u32,
    pub shown_version: u32,
    pub versions: Vec<Version>,
}
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Version {
    pub version: u32,
    pub title: String,
}

/// A Markdown document with a diagram, a chart or a generated view in it,
/// ready to draw as the chat draws a reply: the reading page cannot run the
/// diagram renderer (it allows no scripts), so these are drawn by the app.
/// An unlabelled code block that opens as a Mermaid diagram counts as one.
pub fn native_body(a: &Artifact) -> Option<String> {
    if a.format != "MARKDOWN" {
        return None;
    }
    const DIAGRAMS: [&str; 7] = ["flowchart", "graph", "sequenceDiagram", "stateDiagram", "classDiagram", "erDiagram", "journey"];
    let mut out = String::with_capacity(a.content.len());
    let mut lines = a.content.lines().peekable();
    let mut inside = false;
    while let Some(line) = lines.next() {
        let fence = line.trim_start().starts_with("```");
        if fence && !inside && line.trim() == "```" && lines.peek().is_some_and(|next| DIAGRAMS.iter().any(|d| next.trim_start().starts_with(d))) {
            out.push_str("```mermaid\n");
            inside = true;
            continue;
        }
        if fence {
            inside = !inside;
        }
        out.push_str(line);
        out.push('\n');
    }
    ["```mermaid", "```ui", "```chart"].iter().any(|f| out.contains(f)).then_some(out)
}

/// The reading style a Markdown artifact is shown in: the app's own colours
/// for the current theme and the chat's text size. The server's reading page
/// (a cream sheet at 17 px) is meant for a browser; inside the app the page
/// sits on the panel and should read as part of it. HTML artifacts keep their
/// own design.
fn reading_style(dark: bool) -> String {
    // bg, text, headings, muted, rule, code, link: theme.rs's tokens.
    let (bg, fg, head, muted, rule, code, link) = if dark {
        ("#1a1a1a", "#c2c2c2", "#ececec", "#8a8a8a", "rgba(255,255,255,.08)", "#292929", "#a9b8f5")
    } else {
        ("#f9f9f9", "#2e2e2e", "#161616", "#7a7a7a", "rgba(0,0,0,.08)", "#ededed", "#2a45c4")
    };
    format!(
        "body{{margin:0;background:{bg};color:{fg};font:14px/1.6 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;-webkit-font-smoothing:antialiased}}\
main{{max-width:680px;margin:0 auto;padding:24px 28px 120px}}\
h1,h2,h3,h4{{color:{head};line-height:1.3;font-weight:600;margin:1.5em 0 .5em}}\
h1{{font-size:22px;margin-top:0}}h2{{font-size:17px}}h3{{font-size:15px}}h4{{font-size:14px}}\
p,ul,ol,blockquote,pre,table{{margin:0 0 1em}}ul,ol{{padding-left:1.4em}}li{{margin:.25em 0}}strong{{color:{head};font-weight:600}}\
blockquote{{border-left:2px solid {rule};padding-left:14px;color:{muted}}}\
code{{background:{code};padding:.1em .35em;border-radius:4px;font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace}}\
pre{{background:{code};padding:12px;border-radius:8px;overflow:auto}}pre code{{padding:0;background:none}}\
a{{color:{link};text-decoration:none}}a:hover{{text-decoration:underline}}hr{{border:0;border-top:1px solid {rule};margin:1.8em 0}}\
.table-scroll{{max-width:100%;overflow-x:auto;margin:0 0 1em;border:1px solid {rule};border-radius:8px}}\
table{{border-collapse:collapse;width:100%;font-size:13px;margin:0}}th,td{{min-width:140px;max-width:400px;border-bottom:1px solid {rule};padding:10px 12px;text-align:left;vertical-align:top;overflow-wrap:anywhere}}th{{color:{head};font-weight:600;background:{code}}}tr:last-child td{{border-bottom:0}}\
img{{max-width:100%;border-radius:6px}}"
    )
}

impl Artifact {
    /// The page the app shows: a Markdown artifact in the app's theme, an HTML one as written.
    pub fn page(&self) -> String {
        if self.format != "MARKDOWN" {
            return self.preview_html.clone();
        }
        let style = format!("<style>{}</style>", reading_style(crate::theme::is_dark()));
        let html = &self.preview_html;
        match (html.find("<style>"), html.find("</style>")) {
            (Some(open), Some(close)) if close > open => format!("{}{style}{}", &html[..open], &html[close + "</style>".len()..]),
            _ => html.replacen("</head>", &format!("{style}</head>"), 1),
        }
    }
}

pub struct Pane {
    pub business: String,
    pub id: String,
    pub requested: Option<u32>,
    pub loaded: Load<Artifact>,
    pub source: bool,
}
impl Client {
    pub fn artifact(&self, business: &str, id: &str, version: Option<u32>) -> ApiResult<Artifact> {
        #[derive(Deserialize)]
        struct Response {
            artifact: Artifact,
        }
        let query = version.map(|v| format!("?version={v}")).unwrap_or_default();
        let base = format!("/api/businesses/{}/artifacts/{}", enc(business), enc(id));
        let mut artifact = self.get::<Response>(&format!("{base}{query}"))?.artifact;
        // Pin the preview to the version just read, even if another editor saves meanwhile.
        artifact.preview_html = self.get_html(&format!("{base}/preview?version={}", artifact.shown_version))?;
        Ok(artifact)
    }
}
/// Where the browser reads an artifact page from: the app's own copy of one
/// version, so a newer version is a new address and the browser loads it.
fn page_path(id: &str, version: u32) -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(format!("Library/Caches/OpenRecord/pages/{id}-v{version}.html")))
}

/// Whether an artifact opens in the browser rather than as a document tab.
pub fn is_page(kind: &str) -> bool {
    kind == "LANDING_PAGE"
}

impl App {
    /// Opens a landing page from the chat in the panel's browser.
    pub fn open_page_artifact(&mut self, id: &str) {
        self.notices_open = false;
        let Some(business) = self.active.clone() else { return };
        // A page already open stays: the landing page gets a tab of its own.
        if self.side.browser.url.is_some() && self.side.browser.artifact.as_deref() != Some(id) {
            self.new_web_tab();
        }
        self.side.browser.artifact = Some(id.to_string());
        self.show_browser_tab();
        // Held beside the chat (not as a tab) so a newer version reloads it.
        self.artifacts.retain(|p| p.id != id);
        self.artifacts.push(Pane { business: business.clone(), id: id.into(), requested: None, loaded: Load::Loading, source: false });
        self.net.artifact(business, id.into(), None);
    }

    /// A page artifact just read: written to its copy and shown in the
    /// browser, when the browser is still the place it was asked for.
    pub fn show_page_artifact(&mut self, id: &str) {
        if self.side.browser.artifact.as_deref() != Some(id) {
            return;
        }
        let Some(a) = self.artifacts.iter().find(|p| p.id == id).and_then(|p| p.loaded.ready()) else { return };
        let Some(path) = page_path(id, a.shown_version) else { return };
        let written = path.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::write(&path, a.page()));
        if written.is_err() {
            self.notice = Some("Couldn't open the page in the browser. Try again.".into());
            return;
        }
        self.browser_open_page(&format!("file://{}", path.display()));
    }

    /// The artifact the browser shows now, if it shows one.
    pub fn browser_artifact(&self) -> Option<&Pane> {
        let id = self.side.browser.artifact.as_deref()?;
        let shown = crate::native_preview::browser_url().or_else(|| self.side.browser.url.clone())?;
        shown.contains(&format!("/pages/{id}-v")).then(|| self.artifacts.iter().find(|p| p.id == id)).flatten()
    }

    /// After a reply lands, re-reads each open artifact the reply saved a newer
    /// version of, so a change asked for in the chat shows in its tab at once.
    pub fn refresh_open_artifacts(&mut self, c: &crate::api::Conversation) {
        let Some(last) = c.messages.iter().rev().find(|m| m.role == "agent") else { return };
        for r in &last.artifacts {
            if let Some(p) = self.artifacts.iter_mut().find(|p| p.id == r.id && p.requested.is_none()) {
                if p.loaded.ready().is_some_and(|a| (a.version as i64) < r.version) {
                    p.loaded = Load::Loading;
                    self.net.artifact(p.business.clone(), p.id.clone(), None);
                }
            }
        }
    }
    pub fn artifact_version(&mut self, version: Option<u32>) {
        let Some(p) = self.front_artifact_mut() else { return };
        p.requested = version;
        p.loaded = Load::Loading;
        let (b, id) = (p.business.clone(), p.id.clone());
        self.net.artifact(b, id, version);
    }
    pub fn artifact_visible(&self) -> bool {
        self.side_shown() && matches!(self.side_tab(), crate::side::SideTab::Artifact(_))
    }
    /// A helper session beside the conversation, when no artifact holds that place.
    pub fn helper_visible(&self) -> bool {
        self.side_shown() && matches!(self.side_tab(), crate::side::SideTab::Helper(_))
    }
    /// Whether the right panel is open beside the page.
    pub fn side_visible(&self) -> bool {
        self.side_shown()
    }
    pub fn preview_visible(&self) -> bool {
        self.artifact_visible() && self.front_artifact().is_some_and(|p| !p.source && p.loaded.ready().is_some_and(|a| native_body(a).is_none()))
    }

    /// An artifact preview runs to the panel's foot with the chat box over it.
    pub fn artifact_preview_float(&self) -> bool {
        self.preview_visible()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the local demo API and a saved artifact"]
    fn live_api_preview_matches_the_browser_document() {
        let client = Client::new("http://localhost:3001");
        client.signin("demo@northstar.test", "password123").expect("demo signin");
        for business in client.businesses().expect("businesses") {
            let list: serde_json::Value = client.get(&format!("/api/businesses/{}/artifacts", enc(&business.id))).expect("artifact list");
            if let Some(id) = list["artifacts"].as_array().and_then(|a| a.first()).and_then(|a| a["id"].as_str()) {
                let artifact = client.artifact(&business.id, id, None).expect("native artifact read");
                let browser = client.get_html(&format!("/api/businesses/{}/artifacts/{}/preview?version={}", enc(&business.id), enc(id), artifact.shown_version)).expect("browser document");
                assert_eq!(artifact.preview_html, browser);
                assert!(artifact.preview_html.contains("<html"));
                if artifact.format == "MARKDOWN" {
                    assert!(artifact.preview_html.contains("<style>"));
                    assert!(artifact.preview_html.contains("<main>"));
                }
                return;
            }
        }
        panic!("no saved artifact available for preview verification");
    }
}
