//! A conversation that belongs to the right panel: what is typed under a
//! document, a page in the browser or a helper stays there, with its own turn,
//! rather than going to the main chat.
//!
//! A helper's thread is the helper session itself: the message goes into it
//! and its pane shows the reply. A document's (or the browser's) thread is a
//! conversation of its own, started by the first message, that names the
//! document in front as the one a change applies to; its exchange shows above
//! the panel's chat box.

use crate::api::Conversation;
use crate::side::SideTab;
use crate::state::{App, Load, Turn};
use rune::Tx;

#[derive(Debug)]
pub struct PanelThread {
    /// The conversation it sends into, and its revision, once there is one.
    pub conversation: Option<(String, i64)>,
    pub turn: Turn,
    /// What has been said in it (a document's or the browser's thread).
    pub log: Load<Conversation>,
    /// Messages typed while it worked, sent once it is done.
    pub queued: Vec<String>,
    /// Folded away by the person; the next message shows it again.
    pub hidden: bool,
}

impl Default for PanelThread {
    fn default() -> Self {
        PanelThread { conversation: None, turn: Turn::Idle, log: Load::Idle, queued: Vec::new(), hidden: false }
    }
}

/// What a panel tab's thread is keyed by: one per document, helper and the browser.
pub fn key_of(tab: &SideTab) -> Option<String> {
    match tab {
        SideTab::Artifact(id) => Some(format!("artifact:{id}")),
        SideTab::Helper(id) => Some(format!("helper:{id}")),
        SideTab::Browser => Some("browser".into()),
        _ => None,
    }
}

impl App {
    /// The thread of the tab in front of the panel, if it has one.
    pub fn panel_key(&self) -> Option<String> {
        key_of(&self.side_tab())
    }

    pub fn panel_thread(&self) -> Option<&PanelThread> {
        self.panel_threads.get(&self.panel_key()?)
    }

    /// Whether any panel thread is at work, for the clock that turns its glyph.
    pub fn panel_working(&self) -> bool {
        self.panel_threads.values().any(|t| matches!(t.turn, Turn::Working { .. }))
    }

    /// Sends what was typed in the panel into the panel's own thread.
    pub fn send_panel(&mut self, key: String, text: String, tx: &mut Tx) {
        let Some(business) = self.chat_scope() else { return };
        // A helper's thread is its session, at the revision last read.
        let helper = key.strip_prefix("helper:").map(str::to_string);
        let helper_at = helper.as_ref().and_then(|id| {
            self.helpers.iter().find(|(h, _)| h == id).and_then(|(_, l)| l.ready()).map(|c| (c.id.clone(), c.revision))
        });
        let viewing = if key.starts_with("artifact:") { self.viewing_artifacts() } else { Vec::new() };
        let out = crate::chat::Outgoing {
            message: text.clone(),
            selection: self.turn_selection(),
            attachments: std::mem::take(&mut self.attachments),
            references: std::mem::take(&mut self.composer_references),
            style: Some(self.prefs.response_style.key().to_string()),
            helpers: self.helper_selection(),
            viewing,
        };
        let progress = self.sent_progress_for_panel();
        let thread = self.panel_threads.entry(key.clone()).or_default();
        if matches!(thread.turn, Turn::Working { .. }) {
            thread.queued.push(text);
            return;
        }
        thread.hidden = false;
        let conversation = match &helper {
            Some(_) => helper_at.or_else(|| thread.conversation.clone()),
            None => thread.conversation.clone(),
        };
        thread.turn = Turn::Working { message: text, request: None, progress, started: std::time::Instant::now(), stopping: false };
        self.attach_error = None;
        self.net.send_panel(key, business, conversation, out);
        tx.instant();
        tx.scroll_to_bottom("panel-thread-scroll");
    }

    /// Stops the panel's turn under way.
    pub fn stop_panel(&mut self) {
        let Some(key) = self.panel_key() else { return };
        let business = self.chat_scope().unwrap_or_default();
        if let Some(PanelThread { turn: Turn::Working { request: Some(r), stopping, .. }, conversation, .. }) = self.panel_threads.get_mut(&key) {
            *stopping = true;
            let conv = conversation.as_ref().map(|(c, _)| c.clone()).unwrap_or_default();
            self.net.cancel(business, conv, Some(r.clone()));
        }
    }

    pub fn hide_panel_thread(&mut self) {
        if let Some(t) = self.panel_key().and_then(|k| self.panel_threads.get_mut(&k)) {
            t.hidden = true;
        }
    }

    /// Progress for a turn's request id, when it is one of the panel's.
    pub fn panel_progress(&mut self, request: &str, events: &[crate::chat::RunEvent]) -> bool {
        for t in self.panel_threads.values_mut() {
            if let Turn::Working { request: Some(r), progress, .. } = &mut t.turn {
                if r == request {
                    progress.apply(events);
                    return true;
                }
            }
        }
        false
    }

    pub fn panel_queued(&mut self, key: &str, conversation: String, request: String) {
        if let Some(t) = self.panel_threads.get_mut(key) {
            if t.conversation.as_ref().is_none_or(|(c, _)| *c != conversation) {
                t.conversation = Some((conversation, 0));
            }
            if let Turn::Working { request: r, .. } = &mut t.turn {
                *r = Some(request);
            }
        }
        self.net.chats();
    }

    pub fn panel_done(&mut self, key: &str, business: String, conversation: String, result: crate::api::ApiResult<()>, tx: &mut Tx) {
        let failed = match self.failed(result) {
            Ok(()) => None,
            Err(e) if e.is_empty() => None,
            Err(e) => Some(e),
        };
        let Some(t) = self.panel_threads.get_mut(key) else { return };
        let stopped = matches!(t.turn, Turn::Working { stopping: true, .. });
        t.turn = match (failed, &t.turn) {
            (Some(error), Turn::Working { message, .. }) if !stopped => Turn::Failed { message: message.clone(), error },
            _ => Turn::Idle,
        };
        let next = if matches!(t.turn, Turn::Idle) && !t.queued.is_empty() { Some(t.queued.remove(0)) } else { None };
        // What was said reloads where it shows: the helper's pane, or this thread.
        if let Some(id) = key.strip_prefix("helper:") {
            self.net.helper(business.clone(), id.to_string());
        } else if !conversation.is_empty() {
            self.net.panel_conversation(key.to_string(), business.clone(), conversation);
        }
        if !business.is_empty() {
            self.net.proposals(business);
        }
        self.net.chats();
        if let Some(text) = next {
            self.send_panel(key.to_string(), text, tx);
        }
    }

    pub fn panel_conversation(&mut self, key: &str, r: crate::api::ApiResult<Option<Conversation>>) {
        let r = self.failed(r);
        // A change asked for here lands in the document open beside it.
        if let Ok(Some(c)) = &r {
            self.refresh_open_artifacts(c);
        }
        let Some(t) = self.panel_threads.get_mut(key) else { return };
        match r {
            Ok(Some(c)) => {
                t.conversation = Some((c.id.clone(), c.revision));
                t.log = Load::Ready(c);
            }
            Ok(None) => {}
            Err(e) => {
                if t.log.ready().is_none() {
                    t.log = Load::Failed(e);
                }
            }
        }
    }

    /// A panel turn's progress, naming the model it goes to, as the main chat's does.
    fn sent_progress_for_panel(&self) -> crate::chat::Progress {
        crate::chat::Progress { model: self.chosen_model().map(|o| (o.brand.clone(), o.name.clone())), ..Default::default() }
    }

    /// The messages a document's or the browser's thread shows: what is
    /// stored, and the message on its way while a turn runs.
    pub fn panel_messages(&self, t: &PanelThread) -> Vec<crate::api::Message> {
        let mut list = t.log.ready().map(|c| c.messages.clone()).unwrap_or_default();
        if let Turn::Working { message, .. } | Turn::Failed { message, .. } = &t.turn {
            let already = list.iter().rev().find(|m| m.role == "user").is_some_and(|m| &m.text == message);
            if !already && !message.is_empty() {
                list.push(crate::api::Message::user(message.clone()));
            }
        }
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panel_thread_follows_its_own_turn_apart_from_the_main_chat() {
        let mut s = App::new();
        let key = "artifact:a1".to_string();
        s.panel_threads.insert(key.clone(), PanelThread {
            turn: Turn::Working { message: "Shorter intro".into(), request: None, progress: Default::default(), started: std::time::Instant::now(), stopping: false },
            ..Default::default()
        });
        s.panel_queued(&key, "c9".into(), "r9".into());
        assert_eq!(s.panel_threads[&key].conversation.as_ref().map(|c| c.0.as_str()), Some("c9"));
        // Progress for the panel's request moves the panel's turn, never the main chat's.
        let step = crate::chat::RunEvent { seq: 1, kind: "TOOL_STARTED".into(), payload: serde_json::json!({ "invocationId": "i", "tool": "read_artifact", "label": "Reading the page" }) };
        assert!(s.panel_progress("r9", std::slice::from_ref(&step)));
        assert!(!s.panel_progress("main-request", &[step]));
        assert!(matches!(s.turn, Turn::Idle));
        match &s.panel_threads[&key].turn {
            Turn::Working { progress, .. } => assert_eq!(progress.current.as_deref(), Some("Reading the page")),
            other => panic!("still working, not {other:?}"),
        }
        // The message on its way shows in the thread until it is stored.
        assert_eq!(s.panel_messages(&s.panel_threads[&key]).last().map(|m| m.text.as_str()), Some("Shorter intro"));
    }

    #[test]
    fn each_panel_tab_has_its_own_thread() {
        assert_eq!(key_of(&SideTab::Artifact("a1".into())).as_deref(), Some("artifact:a1"));
        assert_eq!(key_of(&SideTab::Helper("h1".into())).as_deref(), Some("helper:h1"));
        assert_eq!(key_of(&SideTab::Browser).as_deref(), Some("browser"));
        assert_eq!(key_of(&SideTab::Launcher), None);
    }
}
