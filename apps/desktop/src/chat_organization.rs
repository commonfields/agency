//! Personal chat lists. Only server acknowledgements change durable state.
use crate::{
    api::{enc, ApiResult, ChatSummary, Client},
    state::App,
};
use rune::TextEdit;
use serde::Deserialize;
use serde_json::{json, Value};
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ListStatus {
    #[default]
    Active,
    Unread,
    Snoozed,
    All,
}
impl ListStatus {
    pub const ALL: [Self; 4] = [Self::Active, Self::Unread, Self::Snoozed, Self::All];
    pub fn key(self) -> &'static str {
        match self {
            Self::Active => "ACTIVE",
            Self::Unread => "UNREAD",
            Self::Snoozed => "SNOOZED",
            Self::All => "ALL",
        }
    }
    pub fn title(self) -> &'static str {
        match self {
            Self::Active => "Active chats",
            Self::Unread => "Unread chats",
            Self::Snoozed => "Snoozed chats",
            Self::All => "All chats",
        }
    }
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatOrganization {
    pub revision: u64,
    pub conversation_revision: u64,
    pub unread: bool,
    pub snoozed_until: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedView {
    pub id: String,
    pub name: String,
    pub status: ListStatus,
    pub business_id: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub revision: u64,
    pub order_initialized: bool,
    pub ordered_ids: Vec<String>,
    pub snooze_presets: Vec<u32>,
    pub views: Vec<SavedView>,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            revision: 0,
            order_initialized: false,
            ordered_ids: vec![],
            snooze_presets: vec![60, 1440, 10080],
            views: vec![],
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub wake_after_ms: Option<u64>,
    pub conversations: Vec<ChatSummary>,
    pub has_more: bool,
    pub preferences: Preferences,
}
pub struct Organization {
    pub wake_at: Option<std::time::Instant>,
    pub retries: u8,
    pub status: ListStatus,
    pub preferences: Preferences,
    pub request: Option<String>,
    pub mutation: Option<String>,
    pub loaded: bool,
    pub changing_view: bool,
    pub has_more: bool,
    pub error: Option<String>,
    pub actions: Option<String>,
    pub view_name: TextEdit,
    pub presets: TextEdit,
    pub read_on_open: Option<(String, u64)>,
}
impl Default for Organization {
    fn default() -> Self {
        Self {
            wake_at: None,
            retries: 0,
            status: ListStatus::Active,
            preferences: Preferences::default(),
            request: None,
            mutation: None,
            loaded: false,
            changing_view: false,
            has_more: false,
            error: None,
            actions: None,
            view_name: TextEdit::new(""),
            presets: TextEdit::new("60, 1440, 10080"),
            read_on_open: None,
        }
    }
}
impl Client {
    pub fn chat_workspace(
        &self,
        status: ListStatus,
        business: Option<&str>,
    ) -> ApiResult<Workspace> {
        self.get(&format!(
            "/api/chat-workspace?status={}{}",
            status.key(),
            business
                .map(|b| format!("&businessId={}", enc(b)))
                .unwrap_or_default()
        ))
    }
    pub fn organize_chat(&self, command: Value) -> ApiResult<()> {
        self.post::<Value>("/api/chat-workspace/commands", command)
            .map(|_| ())
    }
}
pub fn duration_label(minutes: u32) -> String {
    if minutes % 10080 == 0 {
        format!(
            "{} week{}",
            minutes / 10080,
            if minutes == 10080 { "" } else { "s" }
        )
    } else if minutes % 1440 == 0 {
        format!(
            "{} day{}",
            minutes / 1440,
            if minutes == 1440 { "" } else { "s" }
        )
    } else if minutes % 60 == 0 {
        format!(
            "{} hour{}",
            minutes / 60,
            if minutes == 60 { "" } else { "s" }
        )
    } else {
        format!("{minutes} minutes")
    }
}
pub fn refusal_message(error: &crate::api::ApiError) -> &'static str {
    let reason = match error {
        crate::api::ApiError::Status(_, body) => serde_json::from_str::<Value>(body).ok(),
        _ => None,
    };
    match reason
        .as_ref()
        .and_then(|body| body.get("reason"))
        .and_then(Value::as_str)
    {
        Some("INVALID_SNOOZE") => {
            "Choose a shorter snooze duration. It must end before this chat's retention deadline."
        }
        Some("NAME_TAKEN") => "You already have a view with that name. Choose another name.",
        Some("LIMIT") => "You can save up to 20 views. Delete a view before adding another.",
        Some("STALE") => {
            "The chat list changed on another device. Review the refreshed list and try again."
        }
        _ => "Chat organization was not saved. Check your connection and try again.",
    }
}
impl App {
    pub fn apply_chat_workspace(
        &mut self,
        id: String,
        result: ApiResult<Workspace>,
        tx: &mut rune::Tx,
    ) {
        if self.chat_organization.request.as_ref() == Some(&id) {
            self.chat_organization.request = None;
            match self.failed(result) {
                Ok(workspace) => {
                    self.chat_organization.retries = 0;
                    self.chat_organization.wake_at = workspace.wake_after_ms.map(|ms| {
                        std::time::Instant::now()
                            + std::time::Duration::from_millis(ms.clamp(1000, 2592000000))
                    });
                    self.chats = workspace.conversations;
                    self.chat_organization.has_more = workspace.has_more;
                    let before = self
                        .chat_organization
                        .preferences
                        .snooze_presets
                        .iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join(", ");
                    if self.chat_organization.presets.text == before {
                        self.chat_organization.presets.replace_text(
                            &workspace
                                .preferences
                                .snooze_presets
                                .iter()
                                .map(u32::to_string)
                                .collect::<Vec<_>>()
                                .join(", "),
                        );
                    }
                    self.chat_organization.preferences = workspace.preferences;
                    self.chat_organization.loaded = true;
                    self.chat_organization.changing_view = false;
                }
                Err(error) if !error.is_empty() => {
                    self.chat_organization.error =
                        Some("Could not load chat views. Try again.".into());
                    self.chat_organization.retries =
                        self.chat_organization.retries.saturating_add(1);
                    self.chat_organization.wake_at =
                        (self.chat_organization.retries <= 5).then(|| {
                            std::time::Instant::now()
                                + std::time::Duration::from_secs(
                                    15 * u64::from(self.chat_organization.retries),
                                )
                        });
                }
                Err(_) => {}
            }
            self.poll_chat_organization(tx);
        }
    }
    pub fn apply_chat_organization(&mut self, id: String, quiet: bool, result: ApiResult<()>) {
        if self.chat_organization.mutation.as_ref() == Some(&id) {
            self.chat_organization.mutation = None;
            let message = result
                .as_ref()
                .err()
                .map(crate::chat_organization::refusal_message);
            if let Err(error) = self.failed(result) {
                if !quiet && !error.is_empty() {
                    self.notice = message.map(str::to_owned);
                }
            }
            self.refresh_chat_workspace();
        }
    }

    pub fn poll_chat_organization(&mut self, tx: &mut rune::Tx) {
        if self.screen != crate::state::Screen::Workspace
            || self.chat_organization.request.is_some()
        {
            return;
        }
        if let Some(wake) = self.chat_organization.wake_at {
            if let Some(wait) = wake.checked_duration_since(std::time::Instant::now()) {
                tx.wake_after(wait);
            } else {
                self.chat_organization.wake_at = None;
                self.refresh_chat_workspace();
            }
        }
    }
    pub fn refresh_chat_workspace(&mut self) {
        if !self.net.live() {
            return;
        }
        let id = crate::api::uuid();
        self.chat_organization.request = Some(id.clone());
        self.chat_organization.error = None;
        self.net
            .chat_workspace(id, self.chat_organization.status, self.chat_filter.clone());
    }
    pub fn choose_chat_list(&mut self, status: ListStatus, business: Option<String>) {
        self.chat_organization.changing_view =
            self.chat_organization.status != status || self.chat_filter != business;
        self.chat_organization.status = status;
        self.chat_filter = business;
        self.show_archived = false;
        self.menu = None;
        self.refresh_chat_workspace();
    }
    pub fn send_chat_organization(&mut self, command: Value, quiet: bool) {
        if self.chat_organization.mutation.is_some() || !self.chat_organization.loaded {
            return;
        }
        let id = crate::api::uuid();
        self.chat_organization.mutation = Some(id.clone());
        self.menu = None;
        self.net.organize_chat(id, command, quiet);
    }
    pub fn chat_list_action(&mut self, kind: &str, id: &str, minutes: Option<u32>) {
        let Some(chat) = self.chats.iter().find(|c| c.id == id) else {
            return;
        };
        let Some(org) = chat.organization.as_ref() else {
            return;
        };
        let mut command = json!({"kind":kind,"id":id,"expectedRevision":org.revision});
        if kind == "READ" {
            command["throughRevision"] = json!(org.conversation_revision)
        }
        if let Some(minutes) = minutes {
            command["untilMs"] = json!((crate::format::now() + i64::from(minutes) * 60) * 1000)
        }
        self.send_chat_organization(command, false);
    }
    pub fn save_chat_view(&mut self) {
        let name = self.chat_organization.view_name.text.trim().to_owned();
        if name.is_empty() {
            self.notice = Some("Name the saved view first.".into());
            return;
        }
        self.send_chat_organization(json!({"kind":"SAVE_VIEW","id":crate::api::uuid(),"expectedRevision":self.chat_organization.preferences.revision,"name":name,"status":self.chat_organization.status.key(),"businessId":self.chat_filter}),false);
    }
    pub fn save_snooze_presets(&mut self) {
        let parsed: Result<Vec<u32>, _> = self
            .chat_organization
            .presets
            .text
            .split(',')
            .map(|v| v.trim().parse::<u32>())
            .collect();
        let Ok(minutes) = parsed else {
            self.notice = Some("Use comma-separated durations in minutes.".into());
            return;
        };
        if minutes.is_empty()
            || minutes.len() > 4
            || minutes.iter().any(|n| *n < 5 || *n > 43200)
            || minutes
                .iter()
                .enumerate()
                .any(|(i, n)| minutes[..i].contains(n))
        {
            self.notice =
                Some("Choose one to four different durations, from 5 to 43,200 minutes.".into());
            return;
        }
        self.send_chat_organization(json!({"kind":"PRESETS","expectedRevision":self.chat_organization.preferences.revision,"minutes":minutes}),false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str, updated: &str, snoozed: Option<&str>) -> ChatSummary {
        serde_json::from_value(json!({
            "id": id, "businessId": null, "businessName": "General chat", "updatedAt": updated,
            "organization": {"revision": 0, "conversationRevision": 2, "unread": true, "snoozedUntil": snoozed}
        })).unwrap()
    }

    #[test]
    fn explicit_server_reset_overrides_legacy_local_order() {
        let mut app = App::with_net(crate::net::Net::new(None));
        app.prefs.chat_order = vec!["old".into()];
        let chats = [
            chat("old", "2026-12-01", None),
            chat("new", "2026-12-02", None),
        ];
        assert_eq!(app.ordered_chats(&chats)[0].id, "old");
        app.chat_organization.preferences.order_initialized = true;
        assert_eq!(app.ordered_chats(&chats)[0].id, "new");
        app.chat_organization.preferences.ordered_ids = vec!["old".into()];
        assert_eq!(app.ordered_chats(&chats)[0].id, "old");
    }

    #[test]
    fn snoozed_view_uses_deadlines_without_overwriting_manual_order() {
        let mut app = App::with_net(crate::net::Net::new(None));
        app.chat_organization.status = ListStatus::Snoozed;
        app.chat_organization.preferences.order_initialized = true;
        app.chat_organization.preferences.ordered_ids = vec!["later".into(), "soon".into()];
        let chats = [
            chat("later", "2026-12-02", Some("2026-12-09T00:00:00Z")),
            chat("soon", "2026-12-01", Some("2026-12-08T00:00:00Z")),
        ];
        assert_eq!(app.ordered_chats(&chats)[0].id, "soon");
        app.chats = chats.to_vec();
        app.reorder_chat("later", -20.0);
        assert!(app.chat_organization.mutation.is_none());
        assert_eq!(app.chat_organization.preferences.ordered_ids[0], "later");
    }
}
