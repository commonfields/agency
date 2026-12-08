//! Composer `@` references: attaching a chat, campaign or page to a message.
//! The desktop sends only `{ kind, id }`; the server verifies ownership and
//! scope and reads the record's text itself.

use serde::{Deserialize, Serialize};

pub const MAX_REFERENCES: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReferenceKind {
    Chat,
    Campaign,
    Page,
}

impl ReferenceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ReferenceKind::Chat => "chat",
            ReferenceKind::Campaign => "campaign",
            ReferenceKind::Page => "page",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            ReferenceKind::Chat => "Chat",
            ReferenceKind::Campaign => "Campaign",
            ReferenceKind::Page => "Page",
        }
    }

    pub fn group_title(self) -> &'static str {
        match self {
            ReferenceKind::Chat => "Chats",
            ReferenceKind::Campaign => "Campaigns",
            ReferenceKind::Page => "Pages",
        }
    }

    pub fn icon(self) -> &'static rune::Icon {
        match self {
            ReferenceKind::Chat => &crate::icons::MESSAGES_SQUARE,
            ReferenceKind::Campaign => &crate::icons::TARGET,
            ReferenceKind::Page => &crate::icons::FILE_TEXT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceItem {
    pub kind: ReferenceKind,
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
}

impl ReferenceItem {
    pub fn key(&self) -> String {
        format!("{}:{}", self.kind.as_str(), self.id.to_ascii_lowercase())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceCatalog {
    #[serde(default)]
    pub chats: Vec<ReferenceItem>,
    #[serde(default)]
    pub campaigns: Vec<ReferenceItem>,
    #[serde(default)]
    pub pages: Vec<ReferenceItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReferenceTrigger {
    /// Byte index of the `@` character in the composer text.
    pub start: usize,
    /// Byte index of the end of the `@query` token (at the caret).
    pub end: usize,
    pub query: String,
}

fn clamp_char_boundary(text: &str, byte_idx: usize) -> usize {
    let mut idx = byte_idx.min(text.len());
    while idx > 0 && !text.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn allowed_before_at(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '(' | '[' | '{' | '"' | '\'' | ',' | ':' | ';')
}

/// Detects an active `@query` token ending at the caret (`focus`).
/// Emails (`name@domain.com`) and slash commands (`/plan`) do not trigger.
pub fn active_trigger(text: &str, focus: usize) -> Option<ReferenceTrigger> {
    if text.starts_with('/') {
        return None;
    }
    let end = clamp_char_boundary(text, focus);
    let before = &text[..end];
    let mut start = None;
    for (idx, ch) in before.char_indices().rev() {
        if ch == '@' {
            let prev = before[..idx].chars().next_back();
            if prev.is_none_or(allowed_before_at) {
                start = Some(idx);
            }
            break;
        }
        if ch.is_whitespace() {
            break;
        }
    }
    let start = start?;
    let query = &before[start + 1..];
    if query.chars().count() > 60 {
        return None;
    }
    Some(ReferenceTrigger {
        start,
        end,
        query: query.to_string(),
    })
}

/// Removes the active `@query` token from the composer after a reference is picked.
pub fn strip_trigger(edit: &mut rune::TextEdit, trigger: &ReferenceTrigger) {
    let start = clamp_char_boundary(&edit.text, trigger.start);
    let end = clamp_char_boundary(&edit.text, trigger.end);
    if start >= end || end > edit.text.len() {
        return;
    }
    let mut next = String::with_capacity(edit.text.len() - (end - start));
    let left = &edit.text[..start];
    let right = &edit.text[end..];
    next.push_str(left);
    if left.ends_with(' ') && right.starts_with(' ') {
        next.push_str(&right[1..]);
    } else {
        next.push_str(right);
    }
    let caret = start.min(next.len());
    edit.replace_text(&next);
    edit.anchor = caret;
    edit.focus = caret;
}

/// Inserts an `@` trigger into the composer (used by the "+" Chat actions menu).
pub fn insert_trigger(edit: &mut rune::TextEdit) {
    let needs_space = !edit.text.is_empty() && !edit.text.ends_with(char::is_whitespace);
    let mut next = edit.text.clone();
    if needs_space {
        next.push(' ');
    }
    next.push('@');
    let caret = next.len();
    edit.replace_text(&next);
    edit.anchor = caret;
    edit.focus = caret;
}

/// Filters referenceable chats, campaigns and pages for the `@` menu.
pub fn filter_items(
    catalog: Option<&ReferenceCatalog>,
    fallback_chats: &[crate::api::ChatSummary],
    fallback_campaigns: &[crate::api::Campaign],
    active_chat_id: Option<&str>,
    business_id: Option<&str>,
    selected: &[ReferenceItem],
    query: &str,
) -> Vec<ReferenceItem> {
    let selected_keys: std::collections::HashSet<String> = selected.iter().map(ReferenceItem::key).collect();
    let exclude_chat = active_chat_id.map(|id| id.to_ascii_lowercase());
    let words: Vec<String> = query.trim().to_lowercase().split_whitespace().map(str::to_string).collect();

    let mut all: Vec<ReferenceItem> = if let Some(cat) = catalog {
        let mut items = Vec::with_capacity(cat.chats.len() + cat.campaigns.len() + cat.pages.len());
        items.extend(cat.chats.iter().cloned());
        if business_id.is_some() {
            items.extend(cat.campaigns.iter().cloned());
            items.extend(cat.pages.iter().cloned());
        }
        items
    } else {
        let mut items = Vec::new();
        for chat in fallback_chats {
            if let Some(bid) = business_id {
                if chat.business_id.as_deref().is_some_and(|cb| cb != bid) {
                    continue;
                }
            }
            items.push(ReferenceItem {
                kind: ReferenceKind::Chat,
                id: chat.id.clone(),
                title: chat.title.clone().unwrap_or_else(|| "New chat".into()),
                subtitle: chat.business_name.clone(),
            });
        }
        if business_id.is_some() {
            for camp in fallback_campaigns {
                items.push(ReferenceItem {
                    kind: ReferenceKind::Campaign,
                    id: camp.id.clone(),
                    title: if camp.title.trim().is_empty() { "Untitled campaign".into() } else { camp.title.clone() },
                    subtitle: format!("{} campaign", camp.status.to_lowercase()),
                });
            }
        }
        items
    };

    all.retain(|item| {
        if item.kind == ReferenceKind::Chat && exclude_chat.as_deref() == Some(item.id.to_ascii_lowercase().as_str()) {
            return false;
        }
        if selected_keys.contains(&item.key()) {
            return false;
        }
        if words.is_empty() {
            return true;
        }
        let hay = format!("{} {} {}", item.kind.as_str(), item.title, item.subtitle).to_lowercase();
        words.iter().all(|w| hay.contains(w))
    });
    all.truncate(18);
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_at_trigger_and_ignores_emails_and_slash_commands() {
        assert_eq!(active_trigger("@pri", 4), Some(ReferenceTrigger { start: 0, end: 4, query: "pri".into() }));
        assert_eq!(active_trigger("Check @spring", 13), Some(ReferenceTrigger { start: 6, end: 13, query: "spring".into() }));
        assert_eq!(active_trigger("(@hero)", 6), Some(ReferenceTrigger { start: 1, end: 6, query: "hero".into() }));
        assert_eq!(active_trigger("Email maya@acme.com", 19), None);
        assert_eq!(active_trigger("/plan @spring", 13), None);
        assert_eq!(active_trigger("Check @spring and more", 22), None);
        assert_eq!(active_trigger("Check @spring and more", 13), Some(ReferenceTrigger { start: 6, end: 13, query: "spring".into() }));
    }

    #[test]
    fn strips_trigger_cleanly_without_leaving_double_spaces() {
        let mut edit = rune::TextEdit::new("Compare @pri next");
        edit.anchor = 12;
        edit.focus = 12;
        let trigger = active_trigger(&edit.text, edit.focus).unwrap();
        strip_trigger(&mut edit, &trigger);
        assert_eq!(edit.text, "Compare next");
        assert_eq!(edit.focus, 8);
    }

    #[test]
    fn filters_out_active_chat_selected_items_and_matches_words() {
        let cat = ReferenceCatalog {
            chats: vec![
                ReferenceItem { kind: ReferenceKind::Chat, id: "c1".into(), title: "Current chat".into(), subtitle: "Acme".into() },
                ReferenceItem { kind: ReferenceKind::Chat, id: "c2".into(), title: "Pricing audit".into(), subtitle: "Acme".into() },
            ],
            campaigns: vec![
                ReferenceItem { kind: ReferenceKind::Campaign, id: "m1".into(), title: "Q4 Pricing Push".into(), subtitle: "Active campaign".into() },
            ],
            pages: vec![
                ReferenceItem { kind: ReferenceKind::Page, id: "p1".into(), title: "Pricing Page".into(), subtitle: "Landing page · v2".into() },
            ],
        };
        let selected = vec![cat.pages[0].clone()];
        let out = filter_items(Some(&cat), &[], &[], Some("c1"), Some("biz-1"), &selected, "pricing");
        assert_eq!(out.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["c2", "m1"]);
        // General chat hides business campaigns and pages.
        let general = filter_items(Some(&cat), &[], &[], None, None, &[], "");
        assert_eq!(general.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["c1", "c2"]);
    }
}
