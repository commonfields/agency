//! The agent chat's data beyond plain text, as the web reads it
//! (`AgentMessage`, `AgentRunProgress` and the harness catalog in
//! `apps/web/app/lib/api.ts` and `lib/harness.ts`): what a run did, the
//! sources it used, the decisions and helpers it started, which model
//! answered, the live journal of a running turn, and the models to pick from.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::api::{ApiResult, Client, enc};

/// One step of a run: the model's reasoning, or a tool it ran.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Activity {
    Thought {
        #[serde(default)]
        text: String,
        #[serde(default)]
        ms: i64,
    },
    Tool {
        #[serde(default)]
        tool: String,
        #[serde(default)]
        text: String,
        #[serde(default)]
        failed: bool,
    },
}

/// A source the answer used: a web page or a record in the workspace.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Citation {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub text: String,
}

impl Citation {
    /// The page's address when the source is on the web.
    pub fn url(&self) -> Option<&str> {
        let s = if self.id.starts_with("http") { self.id.as_str() } else { self.text.as_str() };
        (s.starts_with("https://") || s.starts_with("http://")).then_some(s)
    }
}

/// A proposal a reply saved, shown as an approval card under it.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct DecisionRef {
    #[serde(rename = "type")]
    pub kind: String,
    pub id: String,
}

impl DecisionRef {
    /// The inbox key of the same decision (`TYPE:id`).
    pub fn key(&self) -> String {
        format!("{}:{}", self.kind, self.id)
    }
}

/// A finished piece of work a reply wrote or changed (a landing page, an
/// article, an email), shown as a card that opens its preview.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ArtifactRef {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub version: i64,
}

impl ArtifactRef {
    /// "Landing page, version 2", in the words the web's card uses.
    pub fn caption(&self) -> String {
        format!("{}, version {}. Saved to your library; nothing is published yet.", self.kind_label(), self.version.max(1))
    }

    /// What kind of piece it is, for people: "Landing page", "Email", …
    pub fn kind_label(&self) -> &'static str {
        match self.kind.as_str() {
            "LANDING_PAGE" => "Landing page",
            "ARTICLE" => "Article",
            "EMAIL" => "Email",
            "AD_COPY" => "Ad copy",
            "SOCIAL_POST" => "Social post",
            "BRIEF" => "Brief",
            "REPORT" => "Report",
            _ => "Document",
        }
    }
}

/// A downloadable file the agent generated during a turn (CSV, JSON, Markdown, etc.).
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedFileRef {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime_type: String,
    #[serde(default)]
    pub size_bytes: usize,
    #[serde(default)]
    pub description: Option<String>,
}

impl GeneratedFileRef {
    pub fn kind_label(&self) -> &'static str {
        match self.mime_type.as_str() {
            "text/csv" => "CSV",
            "application/json" => "JSON",
            "text/markdown" => "Markdown",
            "text/html" => "HTML",
            "application/xml" => "XML",
            "text/yaml" => "YAML",
            "text/tab-separated-values" => "TSV",
            "image/svg+xml" => "SVG",
            _ => "Text",
        }
    }

    pub fn extension(&self) -> &'static str {
        match self.mime_type.as_str() {
            "text/csv" => "csv",
            "application/json" => "json",
            "text/markdown" => "md",
            "text/html" => "html",
            "application/xml" => "xml",
            "text/yaml" => "yaml",
            "text/tab-separated-values" => "tsv",
            "image/svg+xml" => "svg",
            _ => "txt",
        }
    }

    pub fn size_label(&self) -> String {
        if self.size_bytes >= 1_048_576 {
            format!("{:.1} MB", self.size_bytes as f64 / 1_048_576.0)
        } else if self.size_bytes >= 1024 {
            format!("{:.1} KB", self.size_bytes as f64 / 1024.0)
        } else {
            format!("{} B", self.size_bytes)
        }
    }

    pub fn detail(&self) -> String {
        let base = format!("{} · {}", self.kind_label(), self.size_label());
        match self.description.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            Some(desc) => format!("{base} · {desc}"),
            None => base,
        }
    }
}

/// A helper session a reply started or reports on.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct TaskRef {
    pub id: String,
    #[serde(default, rename = "sessionId")]
    pub session_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub model: Option<String>,
}

pub fn role_label(role: &str) -> &'static str {
    match role {
        "researcher" => "Research",
        "seo" => "Search",
        "aeo" => "AI answers",
        "content" => "Content",
        "analyst" => "Measurement",
        "reviewer" => "Review",
        "verifier" => "Fact-check",
        _ => "Helper",
    }
}

pub fn task_status(status: &str) -> &'static str {
    match status {
        "RUNNING" => "Working",
        "COMPLETED" => "Done",
        "FAILED" => "Stopped",
        "CANCELLED" => "Cancelled",
        _ => "Interrupted",
    }
}

/// How the run behind a reply ended, and the checks it could not make.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct RunRef {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub gaps: Vec<String>,
}

/// Which provider and model answered.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Inference {
    #[serde(default)]
    pub provider: String,
    #[serde(default, rename = "requestedModel")]
    pub model: Option<String>,
}

/// Where a message came from when another session sent it.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Origin {
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
}

impl Origin {
    pub fn text(&self) -> String {
        match self.kind.as_str() {
            "result" => format!("Result from \u{201c}{}\u{201d}", self.title.as_deref().unwrap_or("a helper")),
            "message" => "Follow-up from another session".into(),
            _ => "Task from the session that started this one".into(),
        }
    }
}

#[derive(Debug,Clone,serde::Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase")]
pub struct ImagePayload {pub mime_type:String,pub data:String}
/// A text file, image or PDF sent with a message. Images and PDFs are uploaded
/// first and sent by `upload`; text files travel in `text`.
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct Attachment {
    #[serde(default)]
    pub image:Option<ImagePayload>,
    /// The server's ID for an uploaded image or PDF.
    #[serde(default)]
    pub upload: Option<String>,
    /// This app's own key while the file uploads; never sent.
    #[serde(skip)]
    pub local: String,
    /// Still uploading: the message cannot be sent yet.
    #[serde(skip)]
    pub pending: bool,
    /// A small preview of an uploaded image, never sent.
    #[serde(skip)]
    pub thumb: Option<ImagePayload>,
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub text: String,
}

impl Attachment {
    pub fn size(&self)->usize {self.text.chars().count()+self.image.as_ref().map(|i|i.data.len()).unwrap_or(0)}
    pub fn lines(&self) -> usize {
        self.text.split('\n').count()
    }
    /// What the chip says beside the name.
    pub fn detail(&self) -> String {
        if self.pending {
            return "Uploading…".into();
        }
        match self.kind.as_str() {
            "application/pdf" => {
                let pages = self.text.split(", ").nth(1).and_then(|p| p.split(' ').next()).and_then(|n| n.parse::<usize>().ok());
                pages.map_or_else(|| "PDF".into(), |n| format!("PDF, {n} page{}", if n == 1 { "" } else { "s" }))
            }
            k if k.starts_with("image/") => "Image".into(),
            _ => {
                let n = self.lines();
                format!("{} line{}", crate::insights::int(n as f64), if n == 1 { "" } else { "s" })
            }
        }
    }
}

/// At most ten files; text files 80,000 characters together (`AgentMessageRequest`).
pub const MAX_FILES: usize = 10;
/// Pasted text longer than this becomes an attachment instead of filling the composer.
pub const PASTE_AS_FILE_CHARS: usize = 1_500;
pub const PASTE_AS_FILE_LINES: usize = 30;
pub const MAX_ATTACHMENT_CHARS: usize = 80_000;

/// Reads a file to attach: text only, within what is left of the limit.
pub fn read_attachment(path: &std::path::Path, used: usize) -> Result<Attachment, String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let bytes = std::fs::read(path).map_err(|e| format!("{name} could not be read: {e}"))?;
    let text = String::from_utf8(bytes).map_err(|_| format!("{name} isn't a text file. Attach text, Markdown, CSV or JSON."))?;
    if used + text.chars().count() > MAX_ATTACHMENT_CHARS {
        return Err(format!("{name} is too long. Files can be 80,000 characters together."));
    }
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let kind = match ext.as_str() {
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        _ => "text/plain",
    };
    Ok(Attachment { name, kind: kind.into(), text, ..Default::default() })
}

/// What one turn sends: the message, the model and any files.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Outgoing {
    pub message: String,
    pub selection: Option<Value>,
    pub attachments: Vec<Attachment>,
    /// Chats, campaigns and pages attached from the composer's `@` picker.
    pub references: Vec<crate::composer_references::ReferenceItem>,
    /// How the person wants answers written (friendly when absent).
    pub style: Option<String>,
    /// The model helpers run on, from Settings (`AgentMessageRequest.helpers`); None lets the agent choose.
    pub helpers: Option<Value>,
    /// The artifacts open beside the chat, the one in front first: what a change
    /// asked for in the chat applies to.
    pub viewing: Vec<String>,
}

/// How much of the chat's memory the model was sent on a turn.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContextUse {
    #[serde(default)]
    pub history_chars: i64,
    #[serde(default)]
    pub budget_chars: i64,
    #[serde(default)]
    pub verbatim: i64,
    #[serde(default)]
    pub compacted: i64,
    #[serde(default)]
    pub omitted: i64,
}

impl ContextUse {
    pub fn percent(&self) -> i64 {
        if self.budget_chars <= 0 { 0 } else { (self.history_chars * 100 / self.budget_chars).min(100) }
    }
    pub fn note(&self) -> String {
        let p = self.percent();
        let older = self.compacted + self.omitted;
        let mut s = format!("Chat memory {p}% full. {} recent message{} go to the model in full", self.verbatim, if self.verbatim == 1 { "" } else { "s" });
        if older > 0 {
            s.push_str(&format!("; {older} older {} summarized to make room", if older == 1 { "one is" } else { "ones are" }));
        }
        s.push('.');
        if p >= 90 {
            s.push_str(" Start a new chat for a fresh topic.");
        }
        s
    }
}

/// A helper session's link to the session that started it.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    #[serde(default)]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
}

// ---- Commands ---------------------------------------------------------------

/// The slash commands the composer offers (`COMMANDS` in `agent-commands.tsx`); each sends `/name`.
pub const COMMANDS: [(&str, &str); 9] = [
    ("marketing", "Find the marketing blocker and work on the next step"),
    ("setup", "Understand and configure this business"),
    ("status", "Current work, channels and blockers"),
    ("plan", "What to do next, most important first"),
    ("report", "What was done, verified and measured"),
    ("campaign", "Prepare and save a campaign from your goal"),
    ("campaign-status", "Campaign priorities, blockers and reviews due"),
    ("campaign-run", "Prepare campaign work; external actions need approval"),
    ("campaign-review", "Review available results and the next experiment"),
];

/// Commands matching what has been typed after "/".
pub fn command_matches(text: &str) -> Vec<(&'static str, &'static str)> {
    let t = text.trim();
    let Some(rest) = t.strip_prefix('/') else { return Vec::new() };
    if !rest.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
        return Vec::new();
    }
    let rest = rest.to_lowercase();
    COMMANDS.iter().filter(|(k, _)| k.starts_with(&rest)).copied().collect()
}

/// Fade duration for a reply that just arrived, in milliseconds — the same 180ms
/// step `@pierre/words` uses on web (`animated: { animation: 'fadeIn', duration: 180 }`).
pub const WORDS_FADE_MS: u64 = 180;

/// How long a fresh reply stays in Pierre Words streaming mode: at least one fade,
/// scaled gently for long answers (capped like the old word-by-word reveal).
pub fn words_reveal_ms(text: &str) -> u64 {
    let words = text.split_whitespace().count().max(1);
    ((words as u64) * WORDS_FADE_MS).clamp(WORDS_FADE_MS, 2200)
}

/// Whether a reply is still in its Words fade-in (`isAnimating` on web).
pub fn words_reveal_active(elapsed: std::time::Duration, text: &str) -> bool {
    elapsed.as_millis() < words_reveal_ms(text) as u128
}

/// A saved prompt the "/" menu offers after the commands: built-in SEO, AEO
/// and GEO playbooks and the account's own (`components/playbooks.tsx`).
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Playbook {
    pub name: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub area: String,
    #[serde(default)]
    pub built_in: bool,
}

/// One entry in the composer's "/" menu.
#[derive(Debug, Clone, PartialEq)]
pub enum MenuEntry {
    /// An OpenRecord command: it runs at once.
    Command(&'static str, &'static str),
    /// A playbook: its prompt is typed in for the person to read, then send.
    Playbook(Playbook),
}

impl MenuEntry {
    pub fn id(&self) -> String {
        match self {
            MenuEntry::Command(n, _) => format!("c:{n}"),
            MenuEntry::Playbook(p) => format!("p:{}", p.name),
        }
    }
    pub fn name(&self) -> &str {
        match self {
            MenuEntry::Command(n, _) => n,
            MenuEntry::Playbook(p) => &p.name,
        }
    }

    /// Text for the command menu's description column (slash skills and playbooks).
    pub fn description(&self) -> String {
        match self {
            MenuEntry::Command(_, d) => (*d).to_string(),
            MenuEntry::Playbook(p) => {
                if !p.title.is_empty() {
                    p.title.clone()
                } else if !p.prompt.is_empty() {
                    p.prompt.lines().next().unwrap_or(&p.prompt).chars().take(160).collect()
                } else {
                    p.name.clone()
                }
            }
        }
    }
}

/// Playbooks matching "/..." typed in the composer: by name first, then by title.
pub fn playbook_matches<'a>(text: &str, list: &'a [Playbook]) -> Vec<&'a Playbook> {
    let t = text.trim();
    let Some(rest) = t.strip_prefix('/') else { return Vec::new() };
    if !rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Vec::new();
    }
    let q = rest.to_lowercase();
    let mut out: Vec<&Playbook> = list.iter().filter(|p| p.name.starts_with(&q)).collect();
    if q.len() > 1 {
        out.extend(list.iter().filter(|p| !p.name.starts_with(&q) && (p.name.contains(&q) || p.title.to_lowercase().contains(&q))));
    }
    out
}

/// The "/" menu for what is typed: OpenRecord's commands, then playbooks.
pub fn menu_entries(text: &str, playbooks: &[Playbook]) -> Vec<MenuEntry> {
    let mut out: Vec<MenuEntry> = command_matches(text).into_iter().map(|(n, d)| MenuEntry::Command(n, d)).collect();
    out.extend(playbook_matches(text, playbooks).into_iter().map(|p| MenuEntry::Playbook(p.clone())));
    out
}

/// A playbook's prompt as typed for this business.
pub fn playbook_text(p: &Playbook, business: Option<&str>) -> String {
    p.prompt.replace("{business}", business.filter(|b| !b.is_empty()).unwrap_or("this business"))
}

/// A playbook command name from a title: lowercase words joined by hyphens, starting with a letter.
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').trim_start_matches(|c: char| !c.is_ascii_lowercase());
    out.chars().take(40).collect::<String>().trim_end_matches('-').to_string()
}

/// A valid playbook command: 2 to 40 lowercase letters, digits or hyphens, starting with a letter.
pub fn valid_command(n: &str) -> bool {
    (2..=40).contains(&n.len()) && n.starts_with(|c: char| c.is_ascii_lowercase()) && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Icon for a finished or running tool step (`toolIcon` in `agent-tool-icon.ts`).
pub fn step_icon(tool: &str, summary: &str) -> &'static rune::Icon {
    use crate::icons as i;
    let t = tool.trim().to_ascii_lowercase();
    let s = summary.to_ascii_lowercase();

    let has = |needle: &str| t.contains(needle);
    let starts = |p: &str| t.starts_with(p);
    let exact = |name: &str| t == name;

    if exact("search_web") {
        return &i::SEARCH;
    }
    if exact("read_web_page") || exact("read_web_pages") || exact("assess_web_page") {
        return &i::GLOBE;
    }
    if exact("map_website") || exact("crawl_website") {
        return &i::NETWORK;
    }
    if exact("audit_website") || exact("measure_web_performance") {
        return &i::GAUGE;
    }
    if exact("find_research_capabilities") || exact("find_capabilities") || exact("tool_feedback") || exact("tool_details") {
        return &i::RADAR;
    }
    if starts("research_") || exact("run_research") || exact("web_research") || exact("ask_ai_assistants") || exact("cross_source_marketing_investigation")
        || exact("read_research_evidence") || exact("read_research_credit") || exact("research_timeline")
    {
        return &i::TELESCOPE;
    }
    if has("investigation") {
        return &i::TELESCOPE;
    }
    if matches!(
        t.as_str(),
        "delegate_task" | "message_session" | "read_task" | "cancel_task" | "list_sessions" | "read_session" | "list_models"
    ) {
        return &i::USERS;
    }
    if exact("read_content_calendar") {
        return &i::CALENDAR_CLOCK;
    }
    if exact("read_reviews") || exact("read_ad_campaigns") || exact("read_linkedin_posts") || exact("prepare_account_action") {
        return &i::BRIEFCASE;
    }
    if exact("prepare_page_change") || starts("prepare_wordpress") || starts("prepare_webflow") || starts("read_connected_execution") {
        return &i::GIT_COMPARE;
    }
    if exact("create_artifact") {
        return &i::PEN_LINE;
    }
    if starts("read_marketing_") || starts("record_campaign_") || starts("propose_campaign_") || starts("bind_campaign_") || starts("prepare_campaign_") {
        return &i::TARGET;
    }
    if starts("read_growth_") || exact("diagnose_marketing_problems") || exact("read_marketing_strategy") || exact("propose_marketing_strategy") || starts("propose_growth_") {
        return &i::TARGET;
    }
    if starts("read_acquisition_") || exact("read_competitors") || exact("analyse_prompts") || starts("compare_acquisition_") || starts("discover_buyer_")
        || starts("propose_acquisition_") || exact("propose_question_set") || starts("read_ai_referral_") || starts("read_buyer_question_")
    {
        return &i::CHART_LINE;
    }
    if matches!(
        t.as_str(),
        "read_search_performance" | "read_revenue" | "read_ad_performance" | "read_results" | "read_local_profile" | "read_record_outcomes"
    ) {
        return &i::CHART_COLUMN;
    }
    if exact("read_business_truth")
        || starts("read_representations")
        || exact("read_discovery_scopes")
        || exact("read_observation")
        || exact("read_proposals")
        || exact("read_decision_feedback")
        || exact("read_artifact")
        || starts("read_wordpress_content")
        || starts("read_webflow_content")
        || exact("read_app_settings")
        || exact("remember")
        || exact("forget_memory")
        || exact("record_outcome_note")
        || exact("record_investigation_note")
    {
        return &i::FILE_TEXT;
    }
    if exact("read_open_issues") || exact("read_issue") || exact("wait_for_decision") || exact("leave_blank") || exact("update_plan") {
        return &i::LIST_CHECKS;
    }
    if starts("propose_") || starts("draft_") || starts("prepare_") {
        return &i::PEN_LINE;
    }
    if has("question") {
        return &i::MESSAGE_CIRCLE_QUESTION;
    }

    if !t.is_empty() {
        if ["acquisition", "referral", "search_performance", "competitor", "observation", "outcomes"].iter().any(|k| has(k)) {
            return &i::CHART_LINE;
        }
        if ["goal", "opportunit", "diagnose", "strategy", "campaign"].iter().any(|k| has(k)) {
            return &i::TARGET;
        }
        if ["truth", "representation", "scope", "record", "proposal", "fact", "memory"].iter().any(|k| has(k)) {
            return &i::FILE_TEXT;
        }
        if ["wordpress", "webflow", "execution", "page_change"].iter().any(|k| has(k)) {
            return &i::GIT_COMPARE;
        }
        if ["session", "task", "delegate", "helper", "model"].iter().any(|k| has(k)) {
            return &i::USERS;
        }
        if has("research") {
            return &i::TELESCOPE;
        }
        if ["issue", "decision", "plan", "blank"].iter().any(|k| has(k)) {
            return &i::LIST_CHECKS;
        }
        if has("capabilit") || has("feedback") {
            return &i::SPARKLES;
        }
    }

    if s.contains("helper") {
        return &i::USERS;
    }
    if s.contains("investigation") || s.contains("research") || s.contains("researched") || s.contains("capabilities") {
        return &i::TELESCOPE;
    }
    if s.contains("competitor") || s.contains("acquisition") || s.contains("measurement") || s.contains("referral") {
        return &i::CHART_LINE;
    }
    if s.contains("fact") || s.contains("facts") || s.contains("proposal") || s.contains("decision") || s.contains("idea") || s.contains("ideas") {
        return &i::FILE_TEXT;
    }
    if s.contains(".com") || s.contains(".io") || s.contains(".net") || s.contains(".org") || (s.contains("read") && s.contains("pages")) {
        return &i::GLOBE;
    }
    if s.contains("goal") || s.contains("positioning") {
        return &i::TARGET;
    }
    if s.contains("search") {
        return &i::SEARCH;
    }

    &i::CIRCLE_DOT
}

/// Backward-compatible alias when only the tool name is known.
pub fn tool_icon(tool: &str) -> &'static rune::Icon {
    step_icon(tool, "")
}

/// "12s", "1m 05s".
pub fn elapsed(ms: i64) -> String {
    let s = (ms / 1000).max(0);
    let m = s / 60;
    if m == 0 { format!("{s}s") } else { format!("{m}m {:02}s", s % 60) }
}

// ---- A running turn ---------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Thinking,
    Working,
    Checking,
}

/// What a running turn is doing, folded from the run journal (`progressOf`).
#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    pub phase: Phase,
    /// The tool running now, as a present-tense label, and its name.
    pub current: Option<String>,
    pub current_tool: Option<String>,
    /// Every tool running now, as (invocation, tool, label), in the order
    /// started: tools that run side by side each get their turn in the headline.
    pub running: Vec<(String, String, String)>,
    /// Helpers this turn started so far, before its reply is stored.
    pub tasks: Vec<TaskRef>,
    /// The model's reasoning in the step under way.
    pub thought: String,
    /// Finished steps, oldest first.
    pub trace: Vec<Activity>,
    /// The answer as it is being written in the step under way, when the server streams it.
    pub answer: String,
    /// The last journal sequence read.
    pub seq: i64,
    /// The notes sent mid-turn that the run has read, by id.
    pub notes_read: Vec<String>,
    /// Questions the run left for the person so far.
    pub blanks: Vec<Blank>,
    /// The plan the run is following, as it last showed it.
    pub plan: Option<Plan>,
    /// The model this turn was sent to, as (brand, name): fixed when it is
    /// sent, so picking another model mid-turn does not relabel it.
    pub model: Option<(String, String)>,
}

/// What the agent will take as given for a message, shown above the chat box
/// once the person pauses typing (feedforward), so they can correct it before
/// sending rather than after a whole turn. Built only from what the app knows
/// for certain: never a guess about what the model will do.
#[derive(Debug, Clone, PartialEq)]
pub enum Forward {
    /// The business the chat is about, or that it is a general chat.
    Scope(String),
    Files(usize),
    /// Changes anything live only after the person approves it.
    ApprovalOnly,
    /// Likely a long turn, and it can be added to while it works.
    Long,
    /// The reply style, which a press changes.
    Style(crate::prefs::Style),
}

impl Forward {
    pub fn text(&self) -> String {
        match self {
            Forward::Scope(s) => s.clone(),
            Forward::Files(1) => "Reads the attached file".into(),
            Forward::Files(n) => format!("Reads {n} attached files"),
            Forward::ApprovalOnly => "Prepares changes for your approval; nothing goes live".into(),
            Forward::Long => "May take a few minutes; you can add to it while it works".into(),
            Forward::Style(s) => format!("{} answer", match s {
                crate::prefs::Style::Friendly => "Friendly",
                crate::prefs::Style::Concise => "Short",
                crate::prefs::Style::Detailed => "Detailed",
            }),
        }
    }
}

/// What the agent will take as given for `text`, in the order shown.
pub fn feedforward(text: &str, business: Option<&str>, files: usize, style: crate::prefs::Style) -> Vec<Forward> {
    let t = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| t.contains(w));
    let mut out = vec![Forward::Scope(match business {
        Some(b) => format!("About {b}"),
        None => "General chat, no business data".into(),
    })];
    if files > 0 {
        out.push(Forward::Files(files));
    }
    if business.is_some() && has(&["publish", "post ", "go live", "launch", "send ", "email", "update the site", "change the page", "edit the page", "on my site", "on the website"]) {
        out.push(Forward::ApprovalOnly);
    }
    if business.is_some() && has(&["research", "find ", "compare", "audit", "analys", "analyz", "investigat", "competitor", "landing page", "write a", "draft", "plan "]) {
        out.push(Forward::Long);
    }
    out.push(Forward::Style(style));
    out
}

/// The cards a paused turn waits on; it carries on once every one is decided.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct Waiting {
    #[serde(default, rename = "itemIds")]
    pub item_ids: Vec<String>,
}

/// One step of the agent's plan.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct PlanStep {
    pub step: String,
    /// "pending", "in_progress" or "completed".
    #[serde(default)]
    pub status: String,
}

/// The checklist the agent shows for work with several steps.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct Plan {
    #[serde(default)]
    pub steps: Vec<PlanStep>,
    #[serde(default)]
    pub note: Option<String>,
}

impl Plan {
    pub fn done(&self) -> usize {
        self.steps.iter().filter(|s| s.status == "completed").count()
    }
}

/// A question the agent left for the person while it carried on, with the
/// answer it assumed meanwhile (`leave_blank`).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Blank {
    pub id: String,
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    pub assumed: String,
}

impl Blank {
    /// How an answer is sent, as a message or a note to the run.
    pub fn answer_text(&self, answer: &str) -> String {
        format!("For «{}»: {}", self.question, answer.trim())
    }

    /// The answer the person gave, if a message or note in `texts` gives one.
    pub fn answered_in<'a>(&self, texts: impl IntoIterator<Item = &'a str>) -> Option<String> {
        let head = format!("For «{}»:", self.question);
        texts.into_iter().find_map(|t| t.strip_prefix(&head).map(|a| a.trim().to_string()))
    }
}

/// A message sent while the agent works: it goes to the run, which reads it
/// between steps, instead of waiting in the queue for the turn to end.
#[derive(Debug, Clone, PartialEq)]
pub struct Steer {
    /// This window's own number for it, until the server names it.
    pub local: u64,
    pub id: Option<String>,
    pub text: String,
    pub read: bool,
}

/// How much of an answer still being written is drawn: everything before a
/// code fence that has not closed yet, so a chart or view block appears whole
/// rather than as its half-written source.
pub fn live_answer(text: &str) -> &str {
    let mut fences = Vec::new();
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        if line.trim_start().starts_with("```") {
            fences.push(at);
        }
        at += line.len();
    }
    if fences.len() % 2 == 1 { text[..fences[fences.len() - 1]].trim_end() } else { text }
}

/// Complete server-sent events taken off the front of `buffer`, each as its
/// event name and data; what is left in `buffer` is an event still arriving.
pub fn sse_events(buffer: &mut String) -> Vec<(String, String)> {
    let mut out = Vec::new();
    loop {
        let normal = buffer.replace("\r\n", "\n");
        let Some(end) = normal.find("\n\n") else {
            *buffer = normal;
            return out;
        };
        let (mut name, mut data) = (String::from("message"), Vec::new());
        for line in normal[..end].lines() {
            if let Some(v) = line.strip_prefix("event:") {
                name = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("data:") {
                data.push(v.strip_prefix(' ').unwrap_or(v).to_string());
            }
        }
        if !data.is_empty() {
            out.push((name, data.join("\n")));
        }
        *buffer = normal[end + 2..].to_string();
    }
}

impl Default for Progress {
    fn default() -> Self {
        Progress { phase: Phase::Thinking, current: None, current_tool: None, running: Vec::new(), tasks: Vec::new(), thought: String::new(), trace: Vec::new(), answer: String::new(), seq: 0, notes_read: Vec::new(), blanks: Vec::new(), plan: None, model: None }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct RunEvent {
    pub seq: i64,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub payload: Value,
}

impl Progress {
    pub fn apply(&mut self, events: &[RunEvent]) {
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        for e in events {
            self.seq = self.seq.max(e.seq);
            let p = &e.payload;
            match e.kind.as_str() {
                "MODEL_REQUESTED" => {
                    self.phase = Phase::Thinking;
                    self.current = None;
                    self.current_tool = None;
                    self.running.clear();
                    self.thought.clear();
                    self.answer.clear();
                }
                "MODEL_THINKING" => self.thought = s(p, "text"),
                "MODEL_ANSWERING" => self.answer.push_str(&s(p, "delta")),
                "MODEL_STEP" => {
                    let thought = Some(s(p, "thought")).filter(|t| !t.is_empty()).unwrap_or_else(|| std::mem::take(&mut self.thought));
                    self.thought.clear();
                    if p.get("toolCalls").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
                        self.phase = Phase::Working;
                        // What the model said before calling tools was not the answer.
                        self.answer.clear();
                    }
                    if !thought.is_empty() {
                        self.trace.push(Activity::Thought { text: thought, ms: p.get("elapsedMs").and_then(Value::as_i64).unwrap_or(0) });
                    }
                }
                "TOOL_STARTED" => {
                    self.phase = Phase::Working;
                    self.current = Some(Some(s(p, "label")).filter(|l| !l.is_empty()).unwrap_or_else(|| "Working".into()));
                    self.current_tool = Some(s(p, "tool")).filter(|t| !t.is_empty());
                    self.running.push((s(p, "invocationId"), s(p, "tool"), self.current.clone().unwrap_or_default()));
                }
                "TOOL_COMPLETED" | "TOOL_FAILED" => {
                    if let Some(plan) = p.get("plan").and_then(|v| serde_json::from_value::<Plan>(v.clone()).ok()).filter(|p| !p.steps.is_empty()) {
                        self.plan = Some(plan);
                    }
                    if let Some(b) = p.get("blank").and_then(|b| serde_json::from_value::<Blank>(b.clone()).ok()) {
                        if !self.blanks.iter().any(|x| x.id == b.id) {
                            self.blanks.push(b);
                        }
                    }
                    for t in p.get("tasks").and_then(Value::as_array).into_iter().flatten() {
                        if let Ok(t) = serde_json::from_value::<TaskRef>(t.clone()) {
                            match self.tasks.iter_mut().find(|x| x.id == t.id) {
                                Some(x) => *x = t,
                                None => self.tasks.push(t),
                            }
                        }
                    }
                    let id = s(p, "invocationId");
                    let tool = s(p, "tool");
                    // The one that finished: by invocation, or the first of that tool.
                    if let Some(i) = self.running.iter().position(|r| !id.is_empty() && r.0 == id).or_else(|| self.running.iter().position(|r| r.1 == tool)) {
                        self.running.remove(i);
                    }
                    match self.running.last() {
                        Some((_, t, l)) => {
                            self.current = Some(l.clone());
                            self.current_tool = Some(t.clone()).filter(|t| !t.is_empty());
                        }
                        None => {
                            self.current = None;
                            self.current_tool = None;
                        }
                    }
                    self.trace.push(Activity::Tool { tool: s(p, "tool"), text: s(p, "summary"), failed: e.kind == "TOOL_FAILED" });
                }
                "VERIFICATION" if p.get("action").and_then(Value::as_str) == Some("NOTES_READ") => {
                    for id in p.get("noteIds").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                        self.notes_read.push(id.to_string());
                    }
                }
                "VERIFICATION" if p.get("action").and_then(Value::as_str) == Some("REMINDED") => {
                    self.phase = Phase::Checking;
                    self.current = None;
                    self.current_tool = None;
                    self.running.clear();
                }
                _ => {}
            }
        }
    }

    /// What the headline says while tools run: each tool running side by side
    /// in turn, a couple of seconds apiece, or `None` between tools.
    pub fn doing(&self, ms: i64) -> Option<(String, String)> {
        if self.phase == Phase::Checking {
            return Some((String::new(), "Checking the answer is complete".into()));
        }
        if self.phase != Phase::Working {
            return None;
        }
        let running: Vec<_> = self.running.iter().filter(|r| !r.2.is_empty()).collect();
        if running.is_empty() {
            return self.current.clone().filter(|l| l != "Working").map(|l| (self.current_tool.clone().unwrap_or_default(), l));
        }
        let (_, tool, label) = running[(ms / 2400).max(0) as usize % running.len()];
        Some((tool.clone(), label.clone()))
    }

    /// The line under way: the tool running, the check, or the last line of reasoning.
    pub fn live(&self) -> String {
        match self.phase {
            Phase::Working => self.current.clone().unwrap_or_else(|| "Working".into()),
            Phase::Checking => "Checking the answer is complete".into(),
            Phase::Thinking => self.thought.trim().lines().filter(|l| !l.trim().is_empty()).last().map(|l| l.trim().to_string()).unwrap_or_else(|| "Thinking".into()),
        }
    }
}

// ---- Models -----------------------------------------------------------------

/// A model the composer offers: the hosted default, or one on a connected provider.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelOption {
    /// "hosted", or "instanceId:modelId".
    pub value: String,
    pub name: String,
    /// The provider it runs on ("hosted" or the harness driver), for the filter.
    pub provider: String,
    /// The connection's name, under the model.
    pub instance: Option<String>,
    /// The brand whose logo it shows.
    pub brand: String,
    /// The hosted model's provider ("gemini"); empty for a connection's model.
    pub vendor: String,
    /// The reasoning efforts the provider reports for this model (Codex, OpenCode and Claude only).
    pub efforts: Vec<String>,
}

impl ModelOption {
    /// The request's `selection`, or `None` for the hosted default.
    pub fn selection(&self) -> Option<Value> {
        let (instance, model) = self.value.split_once(':')?;
        Some(json!({ "instanceId": instance, "model": model }))
    }
}

pub const DRIVERS: [&str; 5] = ["codex", "claude", "opencode", "cursor", "cliproxy"];

pub fn driver_name(d: &str) -> &'static str {
    match d {
        "codex" => "Codex",
        "claude" => "Claude Code",
        "opencode" => "OpenCode",
        "cursor" => "Cursor",
        "cliproxy" => "CLIProxyAPI",
        _ => "OpenRecord hosted",
    }
}

/// Hosted first, then each ready provider's enabled models in the fixed driver order (`modelOptions`).
pub fn model_options(catalog: &Value) -> Vec<ModelOption> {
    let mut out = Vec::new();
    if let Some(h) = catalog.get("hosted").filter(|h| !h.is_null()) {
        let (provider, model) = (h.get("provider").and_then(Value::as_str).unwrap_or(""), h.get("model").and_then(Value::as_str).unwrap_or(""));
        out.push(ModelOption { value: "hosted".into(), name: model.into(), provider: "hosted".into(), instance: None, brand: crate::brands::model_brand(model, provider), vendor: provider.into(), efforts: Vec::new() });
    }
    let instances = catalog.get("instances").and_then(Value::as_array).cloned().unwrap_or_default();
    for driver in DRIVERS {
        for i in instances.iter().filter(|i| i.get("driver").and_then(Value::as_str) == Some(driver)) {
            let b = |k: &str| i.get(k).and_then(Value::as_bool).unwrap_or(false);
            let st = |k: &str| i.get(k).and_then(Value::as_str).unwrap_or("");
            if !(b("enabled") && b("installed") && st("auth") != "unauthenticated" && st("state") == "ready") {
                continue;
            }
            let off: Vec<&str> = i.get("disabledModels").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            for m in i.get("models").and_then(Value::as_array).into_iter().flatten() {
                let id = m.get("id").and_then(Value::as_str).unwrap_or("");
                if id.is_empty() || off.contains(&id) {
                    continue;
                }
                out.push(ModelOption {
                    value: format!("{}:{id}", st("id")),
                    name: m.get("name").and_then(Value::as_str).unwrap_or(id).into(),
                    provider: driver.into(),
                    instance: Some(st("name").into()),
                    brand: crate::brands::model_brand(id, driver),
                    vendor: String::new(),
                    efforts: if matches!(driver, "codex" | "opencode" | "claude") {
                        m.get("reasoningEfforts").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
                    } else {
                        Vec::new()
                    },
                });
            }
        }
    }
    out
}

/// Claude Code's "default" row when the same connection also lists the model
/// it resolves to under its own name: the bridge names both "Opus 5.5", so the
/// picker shows one. The alias stays in the catalog, so a saved pick and its
/// replies keep their name.
pub fn is_alias_twin(o: &ModelOption, options: &[ModelOption]) -> bool {
    let Some((instance, "default")) = o.value.split_once(':') else { return false };
    o.provider == "claude"
        && options.iter().any(|x| x.value != o.value && x.name == o.name && x.value.split_once(':').is_some_and(|(i, _)| i == instance))
}

/// A reasoning effort as the composer names it.
pub fn effort_label(e: &str) -> String {
    match e {
        "xhigh" => "Extra high".into(),
        "none" => "Off".into(),
        _ => {
            let mut c = e.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        }
    }
}

/// The model chosen last, kept between launches as the web keeps it in the browser.
pub fn stored_model() -> Option<String> {
    if rune::tooling::headless_run().is_some() {
        return None;
    }
    std::fs::read_to_string(model_path()?).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn store_model(value: &str) {
    if let Some(p) = model_path() {
        let _ = std::fs::create_dir_all(p.parent().unwrap_or(&p));
        let _ = std::fs::write(p, value);
    }
}

fn model_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join("Library/Application Support/OpenRecord/agent-model"))
}

/// One message waiting on the server behind the chat's turn.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct QueuedItem {
    pub id: String,
    pub text: String,
}

/// A chat's queued messages on the server, first first; `held` once the person
/// stopped a turn (or one failed), until they resume it.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ServerQueue {
    #[serde(default)]
    pub held: bool,
    #[serde(default)]
    pub items: Vec<QueuedItem>,
}

/// What a change to the queue returns: the queue now, and the request it started, if any.
#[derive(Clone, Debug, Deserialize)]
pub struct QueueChange {
    pub queue: ServerQueue,
    #[serde(default)]
    pub started: Option<String>,
}

/// A request the server holds for a conversation (`GET /api/agent/requests`).
#[derive(Clone, Debug, Deserialize)]
pub struct PendingRequest {
    pub request_id: String,
    #[serde(default)]
    pub message: Option<String>,
}

// ---- Calls ------------------------------------------------------------------

impl Client {
    /// The live journal of the run answering a request, after `after`.
    pub fn progress(&self, request: &str, after: i64) -> ApiResult<Vec<RunEvent>> {
        #[derive(Deserialize)]
        struct R {
            #[serde(default)]
            events: Vec<RunEvent>,
        }
        Ok(self.get::<R>(&format!("/api/agent/runs/progress?requestId={}&after={after}", enc(request)))?.events)
    }

    /// The same journal as one held connection of server-sent events.
    pub fn progress_stream(&self, request: &str, after: i64) -> ApiResult<Box<dyn std::io::Read + Send + Sync + 'static>> {
        self.open_stream(&format!("/api/agent/runs/stream?requestId={}&after={after}", enc(request)))
    }

    /// The turn still in flight in a conversation, or one that failed since
    /// the conversation last changed, so a reopened chat attaches to it rather
    /// than sending again (`pendingRequest` on the web).
    pub fn pending_request(&self, conversation: &str) -> ApiResult<Option<PendingRequest>> {
        #[derive(Deserialize)]
        struct R {
            request: Option<PendingRequest>,
        }
        Ok(self.get::<R>(&format!("/api/agent/requests?conversationId={}", enc(conversation)))?.request)
    }

    /// Stops one request; it settles on its own after this.
    /// Sends a note to a request while its run works; its id, or why it was refused.
    pub fn note(&self, request: &str, text: &str) -> ApiResult<String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct R {
            note_id: String,
        }
        self.post::<R>(&format!("/api/agent/requests/{}/notes", enc(request)), json!({ "text": text })).map(|r| r.note_id)
    }

    // ---- The chat's queue on the server ------------------------------------

    pub fn queue(&self, conversation: &str) -> ApiResult<ServerQueue> {
        self.get(&format!("/api/agent/conversations/{}/queue", enc(conversation)))
    }

    /// Queues a message behind the turn (first: before the others); an idle chat sends it at once.
    pub fn queue_add(&self, conversation: &str, text: &str, selection: Option<Value>, style: Option<String>, helpers: Option<Value>, references: &[crate::composer_references::ReferenceItem], first: bool) -> ApiResult<QueueChange> {
        // Sent as a turn would be: this app draws generated views.
        let mut body = json!({ "text": text, "surfaces": ["ui"] });
        if let Some(h) = helpers {
            body["helpers"] = h;
        }
        if let Some(s) = selection {
            body["selection"] = s;
        }
        if let Some(s) = style {
            body["style"] = json!(s);
        }
        if !references.is_empty() {
            body["references"] = json!(references.iter().map(|r| json!({ "kind": r.kind.as_str(), "id": r.id })).collect::<Vec<_>>());
        }
        if first {
            body["first"] = json!(true);
        }
        self.post(&format!("/api/agent/conversations/{}/queue", enc(conversation)), body)
    }

    pub fn queue_edit(&self, item: &str, text: &str) -> ApiResult<ServerQueue> {
        self.patch(&format!("/api/agent/queue/{}", enc(item)), json!({ "text": text }))
    }

    /// Moves a message before another (None: to the end).
    pub fn queue_move(&self, item: &str, before: Option<&str>) -> ApiResult<ServerQueue> {
        self.post(&format!("/api/agent/queue/{}/move", enc(item)), json!({ "before": before }))
    }

    pub fn queue_remove(&self, item: &str) -> ApiResult<ServerQueue> {
        self.delete(&format!("/api/agent/queue/{}", enc(item)))
    }

    pub fn queue_resume(&self, conversation: &str) -> ApiResult<QueueChange> {
        self.post(&format!("/api/agent/conversations/{}/queue/resume", enc(conversation)), json!({}))
    }

    /// Sends a message next: the turn under way stops and the queue is released.
    pub fn queue_send_now(&self, item: &str) -> ApiResult<QueueChange> {
        self.post(&format!("/api/agent/queue/{}/send-now", enc(item)), json!({}))
    }

    pub fn cancel_request(&self, request: &str) -> ApiResult<()> {
        self.post::<Value>(&format!("/api/agent/requests/{}/cancel", enc(request)), json!({})).map(|_| ())
    }

    /// Stops the turn in flight; the request settles on its own after this.
    pub fn cancel(&self, business: &str, conversation: &str) -> ApiResult<()> {
        self.post::<Value>(&format!("{}/cancel", crate::api::agent_base(business)), json!({ "conversationId": conversation })).map(|_| ())
    }

    /// Archives a chat the person is done with, or brings it back.
    pub fn archive(&self, conversation: &str, archived: bool) -> ApiResult<()> {
        self.post::<Value>(&format!("/api/agent/conversations/{}/archive", enc(conversation)), json!({ "archived": archived })).map(|_| ())
    }

    pub fn archived_chats(&self) -> ApiResult<Vec<crate::api::ChatSummary>> {
        #[derive(Deserialize)]
        struct R {
            conversations: Vec<crate::api::ChatSummary>,
        }
        Ok(self.get::<R>("/api/agent/conversations?archived=1")?.conversations.into_iter().filter(|c| c.parent_session_id.is_none()).collect())
    }

    pub fn catalog(&self) -> ApiResult<Vec<ModelOption>> {
        Ok(model_options(&self.get::<Value>("/api/agent/providers")?))
    }
}

#[cfg(test)]
mod alias_tests {
    use super::{ModelOption, is_alias_twin};

    fn opt(value: &str, name: &str) -> ModelOption {
        ModelOption { value: value.into(), name: name.into(), provider: "claude".into(), instance: Some("Claude Code".into()), brand: String::new(), vendor: String::new(), efforts: Vec::new() }
    }

    #[test]
    fn it_hides_the_default_alias_only_beside_its_twin() {
        let list = vec![opt("cl:default", "Opus 5.5"), opt("cl:opus", "Opus 5.5"), opt("cl:sonnet", "Sonnet 5.5")];
        assert!(is_alias_twin(&list[0], &list));
        assert!(!is_alias_twin(&list[1], &list));
        let alone = vec![opt("cl:default", "Opus 5.5"), opt("cl:sonnet", "Sonnet 5.5")];
        assert!(!is_alias_twin(&alone[0], &alone));
    }
}

#[cfg(test)]
mod feedforward_tests {
    use super::{Forward, feedforward};
    use crate::prefs::Style;

    #[test]
    fn it_names_only_what_the_app_knows_for_certain() {
        let f = feedforward("Draft a landing page and publish it on the website", Some("Northstar"), 1, Style::Concise);
        assert_eq!(f, vec![Forward::Scope("About Northstar".into()), Forward::Files(1), Forward::ApprovalOnly, Forward::Long, Forward::Style(Style::Concise)]);
        // A quick question about the business gets the plain facts only.
        assert_eq!(feedforward("How many visits yesterday?", Some("Northstar"), 0, Style::Friendly), vec![Forward::Scope("About Northstar".into()), Forward::Style(Style::Friendly)]);
        // A general chat has no business data and promises nothing about publishing.
        assert_eq!(feedforward("publish this", None, 0, Style::Friendly)[0], Forward::Scope("General chat, no business data".into()));
        assert!(!feedforward("publish this", None, 0, Style::Friendly).contains(&Forward::ApprovalOnly));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playbooks_follow_commands_in_the_menu() {
        let p = |n: &str, t: &str| Playbook { name: n.into(), title: t.into(), prompt: "Audit {business}".into(), area: "SEO".into(), built_in: true };
        let list = vec![p("seo-audit", "Search audit and the first fix"), p("schema-kit", "Structured data"), p("status-page", "x")];
        let names: Vec<String> = menu_entries("/s", &list).iter().map(|e| e.name().to_string()).collect();
        assert_eq!(names, ["setup", "status", "seo-audit", "schema-kit", "status-page"]);
        // Past one letter, a title match counts too.
        let names: Vec<String> = menu_entries("/audit", &list).iter().map(|e| e.name().to_string()).collect();
        assert_eq!(names, ["seo-audit"]);
        assert!(menu_entries("/seo audit", &list).is_empty());
        assert_eq!(playbook_text(&list[0], Some("Northstar")), "Audit Northstar");
        assert_eq!(playbook_text(&list[0], None), "Audit this business");
    }

    #[test]
    fn replies_use_words_fade_timing() {
        use std::time::Duration;
        let short = "hi there";
        assert!(words_reveal_active(Duration::from_millis(50), short));
        assert!(!words_reveal_active(Duration::from_millis(500), short));
        let long = "one two three four five six seven eight nine ten";
        assert_eq!(words_reveal_ms(long), 10 * WORDS_FADE_MS);
    }

    #[test]
    fn playbook_names_are_slugs() {
        assert_eq!(slug("Monthly SEO report!"), "monthly-seo-report");
        assert_eq!(slug("2026 plan"), "plan");
        assert!(valid_command("monthly-seo"));
        assert!(!valid_command("9lives"));
        assert!(!valid_command("a"));
    }

    #[test]
    fn commands_match_what_is_typed() {
        assert_eq!(command_matches("/camp").len(), 4);
        assert_eq!(command_matches("/").len(), 9);
        assert!(command_matches("/plan this").is_empty());
        assert!(command_matches("plan").is_empty());
    }

    #[test]
    fn memory_note() {
        let c = ContextUse { history_chars: 95, budget_chars: 100, verbatim: 1, compacted: 3, omitted: 0 };
        assert_eq!(c.note(), "Chat memory 95% full. 1 recent message go to the model in full; 3 older ones are summarized to make room. Start a new chat for a fresh topic.");
    }

    #[test]
    fn the_headline_turns_through_tools_running_side_by_side() {
        use super::{Progress, RunEvent};
        let ev = |seq, kind: &str, payload| RunEvent { seq, kind: kind.into(), payload };
        let mut p = Progress::default();
        assert_eq!(p.doing(0), None);
        p.apply(&[
            ev(1, "TOOL_STARTED", serde_json::json!({ "invocationId": "a", "tool": "read_web_page", "label": "Browsing tonychen.xyz" })),
            ev(2, "TOOL_STARTED", serde_json::json!({ "invocationId": "b", "tool": "search_web", "label": "Searching the web" })),
        ]);
        assert_eq!(p.doing(0).unwrap().1, "Browsing tonychen.xyz");
        assert_eq!(p.doing(2400).unwrap().1, "Searching the web");
        // One finishing leaves the other still shown, not a blank "Working".
        p.apply(&[ev(3, "TOOL_COMPLETED", serde_json::json!({ "invocationId": "a", "tool": "read_web_page", "summary": "Read" }))]);
        assert_eq!(p.doing(0).unwrap().1, "Searching the web");
        assert_eq!(p.current.as_deref(), Some("Searching the web"));
        p.apply(&[ev(4, "TOOL_COMPLETED", serde_json::json!({ "invocationId": "b", "tool": "search_web", "summary": "3 results" }))]);
        assert_eq!(p.doing(0), None);
        p.apply(&[ev(5, "MODEL_REQUESTED", serde_json::json!({}))]);
        assert_eq!(p.doing(0), None);
    }

    #[test]
    fn step_icons_match_the_tool_or_summary() {
        use super::{step_icon, tool_icon};
        use crate::icons::{self as i, CIRCLE_DOT, CHART_LINE, FILE_TEXT, GLOBE, RADAR, TELESCOPE, USERS};
        assert!(std::ptr::eq(step_icon("find_research_capabilities", ""), &RADAR));
        assert!(std::ptr::eq(step_icon("research_company", ""), &TELESCOPE));
        assert!(std::ptr::eq(step_icon("open_investigation", ""), &TELESCOPE));
        assert!(std::ptr::eq(step_icon("read_business_truth", ""), &FILE_TEXT));
        assert!(std::ptr::eq(step_icon("read_competitors", ""), &CHART_LINE));
        assert!(std::ptr::eq(step_icon("delegate_task", ""), &USERS));
        assert!(std::ptr::eq(step_icon("", "Helper finished comparing competitors"), &USERS));
        assert!(std::ptr::eq(step_icon("", "8 approved facts read"), &FILE_TEXT));
        assert!(std::ptr::eq(step_icon("", "Read cueup.io homepage"), &GLOBE));
        assert!(std::ptr::eq(step_icon("unknown_tool", ""), &CIRCLE_DOT));
        assert!(std::ptr::eq(tool_icon("search_web"), &i::SEARCH));
    }

    #[test]
    fn progress_folds_the_journal() {
        let ev = |seq, kind: &str, payload: Value| RunEvent { seq, kind: kind.into(), payload };
        let mut p = Progress::default();
        p.apply(&[
            ev(1, "MODEL_REQUESTED", json!({})),
            ev(2, "MODEL_THINKING", json!({ "text": "Look at the goal\nthen the answers" })),
        ]);
        assert_eq!(p.live(), "then the answers");
        p.apply(&[ev(3, "MODEL_STEP", json!({ "toolCalls": [{}], "elapsedMs": 900 })), ev(4, "TOOL_STARTED", json!({ "tool": "search_web", "label": "Searching the web" }))]);
        assert_eq!((p.phase, p.live(), p.trace.len()), (Phase::Working, "Searching the web".to_string(), 1));
        p.apply(&[ev(5, "TOOL_FAILED", json!({ "tool": "search_web", "summary": "Search failed" }))]);
        assert_eq!(p.trace[1], Activity::Tool { tool: "search_web".into(), text: "Search failed".into(), failed: true });
        assert_eq!(p.seq, 5);
    }

    #[test]
    fn options_list_ready_models() {
        let catalog = json!({
            "hosted": { "provider": "gemini", "model": "gemini-3-flash" },
            "instances": [
                { "id": "i1", "driver": "claude", "name": "This Mac", "enabled": true, "installed": true, "auth": "authenticated", "state": "ready",
                  "models": [{ "id": "claude-sonnet-5-5", "name": "Sonnet 5.5" }, { "id": "claude-haiku-5-5", "name": "Haiku 5.5" }], "disabledModels": ["claude-haiku-5-5"] },
                { "id": "i2", "driver": "codex", "name": "Off", "enabled": false, "installed": true, "auth": "authenticated", "state": "ready", "models": [{ "id": "gpt-5", "name": "GPT-5" }] }
            ]
        });
        let o = model_options(&catalog);
        assert_eq!(o.iter().map(|x| x.value.as_str()).collect::<Vec<_>>(), ["hosted", "i1:claude-sonnet-5-5"]);
        assert_eq!(o[1].brand, "claude");
        assert_eq!(o[1].selection(), Some(json!({ "instanceId": "i1", "model": "claude-sonnet-5-5" })));
        assert_eq!(o[0].selection(), None);
    }

    #[test]
    fn reads_message_parts() {
        let m: crate::api::Message = serde_json::from_value(json!({
            "role": "agent", "text": "Done",
            "activity": [{ "kind": "thought", "text": "hm", "ms": 3 }, { "kind": "tool", "tool": "search_web", "text": "Searched" }],
            "citations": [{ "kind": "web", "id": "https://example.com/a", "text": "Example" }],
            "decisions": [{ "type": "GROWTH_OPPORTUNITY", "id": "g1" }],
            "run": { "id": "r", "status": "COMPLETED", "gaps": ["pricing"] },
            "inference": { "provider": "claude", "requestedModel": "claude-sonnet-5-5" },
            "durationMs": 12000
        }))
        .unwrap();
        assert_eq!(m.activity.len(), 2);
        assert_eq!(m.citations[0].url(), Some("https://example.com/a"));
        assert_eq!(m.decisions[0].key(), "GROWTH_OPPORTUNITY:g1");
        assert_eq!(m.run.as_ref().unwrap().gaps, ["pricing"]);
        assert_eq!(elapsed(m.duration_ms.unwrap()), "12s");
        assert_eq!(elapsed(65_000), "1m 05s");
    }

    #[test]
    fn a_streamed_answer_grows_and_gives_way_to_tool_work() {
        let ev = |seq: i64, kind: &str, payload: Value| RunEvent { seq, kind: kind.into(), payload };
        let mut p = Progress::default();
        p.apply(&[ev(1, "MODEL_REQUESTED", json!({})), ev(2, "MODEL_ANSWERING", json!({ "delta": "Let me " })), ev(3, "MODEL_ANSWERING", json!({ "delta": "check." }))]);
        assert_eq!(p.answer, "Let me check.");
        p.apply(&[ev(4, "MODEL_STEP", json!({ "toolCalls": ["read_revenue"] }))]);
        assert_eq!(p.answer, "");
        p.apply(&[ev(5, "MODEL_REQUESTED", json!({})), ev(6, "MODEL_ANSWERING", json!({ "delta": "Revenue is up." })), ev(7, "MODEL_STEP", json!({ "toolCalls": [] }))]);
        assert_eq!(p.answer, "Revenue is up.");
    }

    #[test]
    fn an_unfinished_code_block_is_not_drawn_yet() {
        assert_eq!(live_answer("Here it is.\n\n```chart\n{\"type\":\"bar\""), "Here it is.");
        let whole = "Here.\n```chart\n{}\n```\nDone";
        assert_eq!(live_answer(whole), whole);
        assert_eq!(live_answer("Plain text"), "Plain text");
    }

    #[test]
    fn server_sent_events_split_across_reads_come_out_whole() {
        let mut buf = String::from("event: run\r\ndata: {\"seq\":1}\r\n\r\n: keep\n\nevent: do");
        assert_eq!(sse_events(&mut buf), vec![("run".to_string(), "{\"seq\":1}".to_string())]);
        assert_eq!(buf, "event: do");
        buf.push_str("ne\ndata: {\"status\":\"COMPLETED\"}\n\n");
        assert_eq!(sse_events(&mut buf), vec![("done".to_string(), "{\"status\":\"COMPLETED\"}".to_string())]);
        assert!(buf.is_empty());
    }
}

/// The request OpenRecord sends to write the weekly brief (apps/api/src/growth-brief.ts, BRIEF_PROMPT).
pub fn is_brief_request(text: &str) -> bool {
    text.starts_with("Write this week's growth brief for this business")
}

#[cfg(test)]
mod brief_request_tests {
    #[test]
    fn only_the_scheduled_brief_request_is_recognised() {
        assert!(super::is_brief_request("Write this week's growth brief for this business (today is 2026-11-15). It is for the owner"));
        assert!(!super::is_brief_request("Can you write this week's growth brief?"));
    }

    #[test]
    fn the_live_plan_follows_the_latest_update_and_survives_on_the_reply() {
        use super::{Plan, Progress, RunEvent};
        use serde_json::{Value, json};
        let ev = |seq, kind: &str, payload: Value| RunEvent { seq, kind: kind.into(), payload };
        let mut p = Progress::default();
        p.apply(&[ev(1, "TOOL_COMPLETED", json!({ "tool": "update_plan", "summary": "Plan: 0 of 2 done", "plan": { "steps": [{ "step": "Read the site", "status": "in_progress" }, { "step": "Draft the page", "status": "pending" }] } }))]);
        assert_eq!(p.plan.as_ref().map(Plan::done), Some(0));
        p.apply(&[ev(2, "TOOL_COMPLETED", json!({ "tool": "read_website", "summary": "Read" }))]);
        assert_eq!(p.plan.as_ref().map(|x| x.steps.len()), Some(2), "a tool without a plan keeps the last one");
        p.apply(&[ev(3, "TOOL_COMPLETED", json!({ "tool": "update_plan", "plan": { "steps": [{ "step": "Read the site", "status": "completed" }, { "step": "Draft the page", "status": "in_progress" }] } }))]);
        assert_eq!(p.plan.as_ref().map(Plan::done), Some(1));
        let m: crate::api::Message = serde_json::from_value(json!({ "role": "agent", "text": "Done", "plan": { "steps": [{ "step": "Read the site", "status": "completed" }] } })).expect("message");
        assert_eq!(m.plan.map(|x| x.done()), Some(1));
    }
}
