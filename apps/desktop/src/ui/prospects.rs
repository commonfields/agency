//! Prospects: lists of local businesses to win as customers, in a table with
//! hairline rows and columns. A business opens in a popup with what its own
//! website shows, the people it names, its contact permission, its stage and
//! an email draft for approval. Businesses come from the built-in map search
//! ("dentist in Austin, US"); "Check websites" reads each one's own site and
//! adds the flags.

use rune::{Color, El, ScrollSpec, TextEdit, col, el, row};
use serde_json::json;

use super::widgets::{Variant, badge, button, field_input, ico, icon_button, label, skeleton};
use crate::icons;
use crate::prospects::{Prospect, Workspace, parse_find};
use crate::state::{App, Load};
use crate::theme::{Theme, shadows, type_};

/// A tick, then name, category, city, website, email, phone, flags, stage.
/// `width` is the fixed size, or the minimum when `grow` is set. Growing columns share the page.
struct Col {
    name: &'static str,
    width: f32,
    grow: bool,
}
const COLUMNS: [Col; 9] = [
    Col { name: "", width: 44.0, grow: false },
    Col { name: "Name", width: 160.0, grow: true },
    Col { name: "Category", width: 120.0, grow: false },
    Col { name: "City", width: 120.0, grow: false },
    Col { name: "Website", width: 140.0, grow: true },
    Col { name: "Email", width: 160.0, grow: true },
    Col { name: "Phone", width: 130.0, grow: false },
    Col { name: "Flags", width: 160.0, grow: true },
    Col { name: "Stage", width: 100.0, grow: false },
];
const ROW_H: f32 = 40.0;

fn action(t: &Theme, key: &str, title: &str, op: &str, body: serde_json::Value, busy: bool, variant: Variant) -> El {
    let op = op.to_string();
    button(t, key, title, variant).disabled(busy).on_press(move |s: &mut App| s.prospect_action(&op, body.clone()))
}

/// A labelled field at a fixed width, so forms never stretch across the page.
fn field(t: &Theme, key: &str, title: &str, value: &TextEdit, width: f32, edit: fn(&mut App) -> &mut TextEdit) -> El {
    let tall = key == "outreach-body";
    col().w(width).gap(6.0).child(label(title, type_::XS_MEDIUM, t.muted_foreground)).child(
        field_input(value, type_::SM, t).key(key.to_string()).w_full().label(title).min_h(if tall { 160.0 } else { 20.0 })
            .on_edit(edit).px(10.0).py(6.0).border(1.0, t.border).radius(8.0),
    )
}

/// The web's segmented control, sized to its items.
fn segmented(t: &Theme, key: &str, items: &[(&str, bool)], pick: impl Fn(&mut App, usize) + Clone + 'static) -> El {
    let mut r = row().key(key.to_string()).self_start().h(32.0).padding(3.0).gap(2.0).radius(8.0).fill(t.accent).role("tablist");
    for (i, (name, on)) in items.iter().enumerate() {
        let pick = pick.clone();
        let mut chip = row().key(format!("{key}-{i}")).h(26.0).px(12.0).radius(6.0).center().role("tab").label(name.to_string()).checked(*on)
            .focusable(true).cursor(rune::Cursor::Pointer).on_press(move |s: &mut App| pick(s, i))
            .child(label(name.to_string(), type_::XS_MEDIUM, if *on { t.foreground } else { t.muted_foreground }));
        if *on {
            chip = shadows(chip.fill(t.control), &t.control_shadow);
        }
        r = r.child(chip);
    }
    r
}

pub fn view(s: &App, t: &Theme, fill: bool) -> El {
    let v = &s.prospects;
    let tabs = segmented(t, "prospect-tabs", &[("Lists", v.tab == 0), ("Monitoring", v.tab == 1), ("Outreach", v.tab == 2)], |s: &mut App, i| s.prospects.tab = i);
    let header = row().w_full().gap(16.0).items_start().justify_between().flex_wrap()
        .child(col().gap(4.0).min_w(280.0).grow(1.0)
            .child(label("Prospects", type_::TITLE, t.foreground).role("heading"))
            .child(label("Local businesses you could win as customers: what each one needs, who runs it, and your outreach.", type_::SM, t.muted_foreground).wrap()))
        .child(row().gap(8.0).center_y().child(tabs)
            .child(icon_button(t, "prospects-refresh", &icons::REFRESH_CW, "Refresh", false).on_press(App::refresh_prospects)));
    let mut page = col().key("prospects").w_full().gap(20.0).child(header);
    if fill {
        page = page.h_full().grow(1.0).min_h(0.0);
    }
    match &v.data {
        Load::Ready(data) => {
            let body = match v.tab {
                1 => monitors(s, t, data),
                2 => outreach(s, t, data),
                _ => lists(s, t, data, fill),
            };
            page = if fill && v.tab != 0 {
                page.child(col().key("prospect-rest").w_full().grow(1.0).min_h(0.0).child(body).scroll(ScrollSpec { stick_bottom: false }))
            } else {
                page.child(body)
            };
        }
        Load::Failed(error) => page = page.child(label(error, type_::SM, t.wrong).wrap()),
        _ => page = page.child(skeleton(t, 4)),
    }
    page
}

// ---------------------------------------------------------------- Lists

fn list_tabs(s: &App, t: &Theme, data: &Workspace, current: Option<&String>) -> El {
    let v = &s.prospects;
    let mut tabs = row().w_full().gap(20.0).center_y().border_sides([0.0, 0.0, 1.0, 0.0], t.border);
    for l in &data.lists {
        let on = current == Some(&l.id);
        let id = l.id.clone();
        tabs = tabs.child(col().key(format!("prospect-list-{}", l.id)).role("tab").checked(on).label(l.name.clone()).focusable(true).cursor(rune::Cursor::Pointer)
            .on_press(move |s: &mut App| { s.prospects.list = Some(id.clone()); s.prospects.offset = 0; s.prospects.selected = None; s.prospects.checked.clear(); s.refresh_prospects(); })
            .child(row().h(36.0).gap(6.0).center_y()
                .child(label(&l.name, if on { type_::SM_MEDIUM } else { type_::SM }, if on { t.foreground } else { t.muted_foreground }))
                .child(label(l.count.to_string(), type_::XS, t.muted_foreground)))
            .child(el().w_full().h(2.0).radius(1.0).fill(if on { t.foreground } else { t.foreground.alpha(0.0) })));
    }
    if v.naming {
        let name = v.name.text.trim().to_string();
        tabs = tabs.child(row().gap(6.0).center_y()
            .child(field_input(&v.name, type_::SM, t).key("prospect-list-name").w(200.0).placeholder("List name, e.g. Dentists in Austin", t.muted_foreground)
                .label("New list name").on_edit(|s: &mut App| &mut s.prospects.name).px(10.0).py(4.0).border(1.0, t.border).radius(8.0)
                .on_submit(|s: &mut App, _| { let name = s.prospects.name.text.trim().to_string(); s.prospects.naming = false; s.prospect_action("list", json!({ "name": name })); }))
            .child(action(t, "prospect-list-create", "Create", "list", json!({ "name": name }), v.busy || name.is_empty(), Variant::Outline))
            .child(button(t, "prospect-list-cancel", "Cancel", Variant::Ghost).on_press(|s: &mut App| s.prospects.naming = false)));
    } else {
        tabs = tabs.child(icon_button(t, "prospect-list-new", &icons::PLUS, "New list", false).on_press(|s: &mut App| { s.prospects.naming = true; s.prospects.name = TextEdit::new(""); }));
    }
    tabs
}

fn lists(s: &App, t: &Theme, data: &Workspace, fill: bool) -> El {
    let v = &s.prospects;
    let current = v.list.as_ref().or_else(|| data.lists.first().map(|l| &l.id));
    let mut page = col().w_full().gap(14.0).child(list_tabs(s, t, data, current));
    if fill {
        page = page.grow(1.0).min_h(0.0);
    }
    let Some(list) = current.cloned() else {
        return page.child(empty(t, "No lists yet", "Create a list with +, then find businesses for it, for example \"dentist in Austin, US\". OpenRecord searches open map data worldwide, with no account needed."));
    };

    // The toolbar: filter this list, find new businesses, check their websites.
    let search = row().h(32.0).w(240.0).px(10.0).gap(8.0).center_y().radius(8.0).border(1.0, t.border)
        .child(ico(&icons::SEARCH, 14.0, t.muted_foreground))
        .child(field_input(&v.search, type_::SM, t).key("prospect-search").w_full().placeholder("Search this list", t.muted_foreground).label("Search this list").on_edit(|s: &mut App| &mut s.prospects.search));
    let find_list = list.clone();
    let submit = move |s: &mut App| {
        match parse_find(&s.prospects.find.text) {
            Some((category, city, country)) => s.prospect_action("find", json!({ "listId": find_list, "category": category, "city": city, "country": country })),
            None => s.prospects.error = Some("Write it as a kind of business in a city, for example \"dentist in Austin, US\".".into()),
        }
    };
    let submit2 = submit.clone();
    let find = row().h(32.0).w(330.0).px(10.0).gap(8.0).center_y().radius(8.0).border(1.0, t.border)
        .child(ico(&icons::PLUS, 14.0, t.muted_foreground))
        .child(field_input(&v.find, type_::SM, t).key("prospect-find").w_full().placeholder("Find businesses: dentist in Austin, US", t.muted_foreground)
            .label("Find businesses").on_edit(|s: &mut App| &mut s.prospects.find).on_submit(move |s: &mut App, _| submit(s)));
    let toolbar = row().w_full().gap(8.0).center_y().flex_wrap()
        .child(search)
        .child(find)
        .child(button(t, "prospect-find", if v.busy { "Working…" } else { "Find" }, Variant::Primary).disabled(v.busy).on_press(move |s: &mut App| submit2(s)))
        .child(el().grow(1.0))
        .child(action(t, "prospect-check", "Check websites", "check", json!({ "listId": list, "limit": 25 }), v.busy, Variant::Outline))
        .child(button(t, "prospect-research", "Ask agent", Variant::Ghost).on_press({
            let list = list.clone();
            move |s: &mut App| s.ask_agent(&format!("Help me fill prospect list {list}. Ask what kind of business and which city if you do not know, then use find_prospects and check_prospect_websites. Rank the businesses by what they most clearly need from us, using their flags and the people their websites name, and say why for the top ten."))
        }));
    page = page.child(toolbar);
    if v.busy {
        page = page.child(label("Working… a search of the open map can take up to a minute.", type_::XS, t.muted_foreground));
    } else if let Some(error) = &v.error {
        page = page.child(label(error, type_::XS, t.wrong).wrap());
    } else if let Some(done) = &v.done {
        page = page.child(label(done, type_::XS, t.muted_foreground).wrap());
    }

    let q = v.search.text.to_lowercase();
    let rows: Vec<&Prospect> = data.prospects.iter().filter(|p| p.list_id == list && (q.is_empty()
        || format!("{} {} {} {}", p.name, p.category.as_deref().unwrap_or(""), p.city.as_deref().unwrap_or(""), p.stage).to_lowercase().contains(&q))).collect();
    if rows.is_empty() {
        return page.child(empty(t, if q.is_empty() { "This list is empty" } else { "No matches" },
            if q.is_empty() { "Find businesses above, for example \"cafe in Lisbon, PT\". Each one comes with its address, phone, website and social accounts where the map has them." } else { "Try another word, or clear the search." }));
    }
    let chosen: Vec<(String, String)> = rows.iter().filter(|p| v.checked.contains(&p.id)).map(|p| (p.id.clone(), p.name.clone())).collect();
    if !chosen.is_empty() {
        let n = chosen.len();
        let ask_about = chosen.clone();
        page = page.child(row().key("prospect-picked").w_full().gap(8.0).center_y()
            .child(label(format!("{n} selected"), type_::SM_MEDIUM, t.foreground))
            .child(el().grow(1.0))
            .child(button(t, "prospect-ask-picked", "Ask the agent", Variant::Outline).on_press(move |s: &mut App| {
                let lines = ask_about.iter().map(|(id, name)| format!("- {name} ({id})")).collect::<Vec<_>>().join("\n");
                s.ask_agent(&format!("Read these prospects with read_prospects. Rank which to contact first, and say why for each:\n{lines}"));
            }))
            .child(button(t, "prospect-clear-picked", "Clear", Variant::Ghost).on_press(|s: &mut App| s.prospects.checked.clear())));
    }
    let table = table(s, t, &rows);
    let scrolled = if fill {
        col().key("prospect-table-scroll").w_full().grow(1.0).min_h(0.0).child(table).scroll_xy()
    } else {
        col().key("prospect-table-x").w_full().child(table).scroll_x()
    };
    let mut frame = col().key("prospect-table-frame").w_full().radius(10.0).clip_rounded(10.0).border(1.0, t.border).child(scrolled);
    if fill {
        frame = frame.grow(1.0).min_h(0.0);
    }
    page = page.child(frame);
    let first = data.offset + 1;
    page.child(row().w_full().gap(8.0).center_y().justify_between()
        .child(label(format!("{}–{} of this list. Map data © OpenStreetMap contributors.", first, data.offset + rows.len()), type_::XS, t.muted_foreground))
        .child(row().gap(6.0)
            .child(button(t, "prospect-previous", "Previous", Variant::Ghost).disabled(data.offset == 0).on_press(|s: &mut App| { s.prospects.offset = s.prospects.offset.saturating_sub(100); s.refresh_prospects(); }))
            .child(button(t, "prospect-next", "Next", Variant::Ghost).disabled(data.next_offset.is_none()).on_press(|s: &mut App| { s.prospects.offset += 100; s.refresh_prospects(); }))))
}

fn empty(t: &Theme, title: &str, body: &str) -> El {
    col().key("prospects-empty").w_full().py(56.0).gap(8.0).items_center()
        .child(ico(&icons::BUILDING, 20.0, t.muted_foreground))
        .child(label(title, type_::SM_MEDIUM, t.foreground))
        .child(label(body, type_::SM, t.muted_foreground).wrap().max_w(460.0))
}

/// The theme's hairline, fainter: `k` of its own opacity.
fn hairline(t: &Theme, k: f32) -> Color {
    t.border.alpha(t.border.a * k)
}

fn cell(t: &Theme, col: &Col, last: bool, content: El) -> El {
    let mut c = row().h_full().px(if col.width <= 44.0 { 4.0 } else { 12.0 }).gap(8.0).center_y().min_w(0.0).child(content);
    c = if col.grow { c.w(0.0).grow(1.0).min_w(col.width) } else { c.w(col.width).shrink() };
    if last { c } else { c.border_sides([0.0, 1.0, 0.0, 0.0], hairline(t, 0.35)) }
}

fn faint(t: &Theme, s: Option<&str>) -> El {
    match s.filter(|s| !s.is_empty()) {
        Some(s) => label(s, type_::SM_13, t.foreground).truncate().min_w(0.0),
        None => label("—", type_::SM_13, t.muted_foreground.alpha(0.6)),
    }
}

fn host(url: &str) -> String {
    url.trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.").trim_end_matches('/').to_string()
}

fn tick(t: &Theme, on: bool) -> El {
    let mut box_ = row().size(16.0, 16.0).radius(4.0).center().border(1.0, if on { t.primary } else { t.border });
    if on {
        box_ = box_.fill(t.primary).child(ico(&icons::CHECK, 12.0, t.primary_foreground));
    }
    box_
}

fn checkbox(t: &Theme, key: &str, on: bool, name: String, toggle: impl Fn(&mut App) + 'static) -> El {
    row()
        .key(key.to_string())
        .w_full()
        .h_full()
        .center()
        .role("checkbox")
        .checked(on)
        .label(name)
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .on_press(toggle)
        .child(tick(t, on))
}

fn table(s: &App, t: &Theme, rows: &[&Prospect]) -> El {
    let ids: Vec<String> = rows.iter().map(|p| p.id.clone()).collect();
    let all = !ids.is_empty() && ids.iter().all(|id| s.prospects.checked.contains(id));
    let pick_all = ids.clone();
    let mut head = row().key("prospect-table-head").role("row").w_full().h(36.0).border_sides([0.0, 0.0, 1.0, 0.0], t.border);
    head = head.child(cell(t, &COLUMNS[0], false, checkbox(t, "prospect-check-all", all, "Select every business on this page".into(), move |s: &mut App| {
        let on = pick_all.iter().all(|id| s.prospects.checked.contains(id));
        if on {
            for id in &pick_all { s.prospects.checked.remove(id); }
        } else {
            for id in &pick_all { s.prospects.checked.insert(id.clone()); }
        }
    })));
    for (i, col) in COLUMNS.iter().enumerate().skip(1) {
        head = head.child(cell(t, col, i + 1 == COLUMNS.len(), label(col.name, type_::XS_MEDIUM, t.muted_foreground).role("columnheader")));
    }
    let mut body = col().w_full().child(head);
    for (k, p) in rows.iter().enumerate() {
        let id = p.id.clone();
        let id_tick = id.clone();
        let on = s.prospects.checked.contains(&p.id);
        let hovered = s.row_hover.as_deref() == Some(format!("prospect:{}", p.id).as_str());
        let email = p.public_email.clone().or_else(|| p.email.clone());
        let mut flags = row().gap(4.0).min_w(0.0);
        let mut kinds: Vec<&String> = p.signal_kinds.iter().filter(|k| k.as_str() != "EMAIL_FOUND").collect();
        kinds.sort_by_key(|k| flag_rank(k));
        for kind in kinds.iter().take(2) {
            let (ink, soft) = flag_tone(t, kind);
            flags = flags.child(badge(t, flag_name(kind), ink, soft, None));
        }
        if kinds.len() > 2 {
            flags = flags.child(label(format!("+{}", kinds.len() - 2), type_::XS, t.muted_foreground));
        } else if kinds.is_empty() {
            flags = flags.child(label(if p.checked_at.is_some() || p.website.is_none() { "—" } else { "Not checked" }, type_::XS, t.muted_foreground.alpha(0.7)));
        }
        let cells = [
            checkbox(t, &format!("prospect-check-{}", p.id), on, format!("Select {}", p.name), move |s: &mut App| {
                if !s.prospects.checked.remove(&id_tick) { s.prospects.checked.insert(id_tick.clone()); }
            }),
            label(&p.name, type_::SM_MEDIUM, t.foreground).truncate().min_w(0.0),
            faint(t, p.category.as_deref()),
            faint(t, p.city.as_deref()),
            faint(t, p.website.as_deref().map(host).as_deref()),
            faint(t, email.as_deref()),
            faint(t, p.phone.as_deref()),
            flags,
            label(stage_name(&p.stage), type_::SM_13, t.muted_foreground),
        ];
        let mut line = row().key(format!("prospect-row-{}", p.id)).role("row").w_full().h(ROW_H)
            .fill(if hovered { t.hover_tint } else { t.hover_tint.alpha(0.0) })
            .cursor(rune::Cursor::Pointer).focusable(true).label(p.name.clone())
            .on_hover_change(super::widgets::track_hover(format!("prospect:{}", p.id)))
            .on_press(move |s: &mut App| s.open_prospect(&id));
        if k + 1 < rows.len() {
            line = line.border_sides([0.0, 0.0, 1.0, 0.0], hairline(t, 0.4));
        }
        for (i, (col, content)) in COLUMNS.iter().zip(cells).enumerate() {
            line = line.child(cell(t, col, i + 1 == COLUMNS.len(), content));
        }
        body = body.child(line);
    }
    col().key("prospect-table").w_full().child(body)
}

fn flag_rank(kind: &str) -> u8 {
    match kind { "WEBSITE_BROKEN" => 0, "NO_LISTED_WEBSITE" => 1, "OUTDATED_WEBSITE" => 2, "NO_ONLINE_BOOKING" => 3, "NO_ONLINE_ORDERING" => 4, "NO_HTTPS" => 5, "NO_SOCIAL_LINKS" => 6, "LOW_RATING" => 7, "RUNS_ADS" => 8, _ => 9 }
}
fn flag_tone(t: &Theme, kind: &str) -> (Color, Color) {
    match kind {
        "WEBSITE_BROKEN" | "LOW_RATING" | "RATING_DROPPED" => (t.wrong, t.wrong_soft),
        "RUNS_ADS" => (t.supported, t.supported_soft),
        _ => (t.partial, t.partial_soft),
    }
}
pub fn flag_name(kind: &str) -> &str {
    match kind {
        "NO_LISTED_WEBSITE" => "No website", "LOW_RATING" => "Low rating", "FEW_REVIEWS" => "Few reviews", "RATING_DROPPED" => "Rating dropped",
        "WEBSITE_BROKEN" => "Website down", "NO_HTTPS" => "No HTTPS", "OUTDATED_WEBSITE" => "Outdated site", "NO_ONLINE_BOOKING" => "No online booking",
        "NO_ONLINE_ORDERING" => "No online ordering", "NO_SOCIAL_LINKS" => "No social links", "RUNS_ADS" => "Runs ads", "EMAIL_FOUND" => "Email found",
        other => other,
    }
}
fn stage_name(stage: &str) -> &str {
    match stage { "NEW" => "New", "RESEARCHING" => "Researching", "READY" => "Ready", "CONTACTED" => "Contacted", "REPLIED" => "Replied", "WON" => "Won", "LOST" => "Lost", s => s }
}
fn state_name(state: &str) -> &str {
    match state {
        "RESEARCH_ONLY" => "Research only", "OPTED_IN" => "Opted in", "SUPPRESSED" => "Suppressed",
        "NEVER_RUN" => "Not run yet", "OBSERVED" => "Results saved", "NO_DATA" => "No results", "FAILED" => "Failed", "INTERRUPTED" => "Interrupted", "RUNNING" => "Running",
        "DRAFT" => "Needs approval", "APPROVED" => "Approved, queued", "SENDING" => "Sending", "ACCEPTED" => "Accepted by provider", "DELIVERED" => "Delivered", "BOUNCED" => "Bounced",
        "COMPLAINED" => "Complaint reported", "UNKNOWN" => "Unknown outcome", "CANCELLED" => "Cancelled",
        other => flag_name(other),
    }
}

// ---------------------------------------------------------------- One business, as a popup

fn window(s: &App) -> (f32, f32) {
    if let Some(run) = rune::tooling::headless_run() { let sz = run.size(); if sz.0 > 0.0 && sz.1 > 0.0 { return sz; } }
    if s.window.0 > 0.0 && s.window.1 > 0.0 { s.window } else { (1280.0, 800.0) }
}

fn section(t: &Theme, title: &str) -> El {
    label(title, type_::XS_MEDIUM, t.muted_foreground).pt(6.0)
}

fn info(t: &Theme, name: &str, value: Option<String>, link: Option<String>) -> El {
    let mut r = row().w_full().gap(12.0).min_h(28.0).center_y().child(label(name, type_::SM_13, t.muted_foreground).w(96.0));
    r = match (value, link) {
        (Some(v), Some(url)) => r.child(label(v, type_::SM_13, t.primary_ink).key(format!("prospect-link-{name}")).role("link").focusable(true)
            .cursor(rune::Cursor::Pointer).on_press_tx(move |s: &mut App, tx| s.open_source(&url, tx))),
        (Some(v), None) => r.child(label(v, type_::SM_13, t.foreground).wrap().grow(1.0).min_w(0.0)),
        _ => r.child(label("Not listed", type_::SM_13, t.muted_foreground.alpha(0.7))),
    };
    r
}

pub fn dialog(s: &App, t: &Theme, data: &Workspace, id: &str) -> Vec<El> {
    let Some(p) = data.prospects.iter().find(|p| p.id == id) else { return vec![] };
    let v = &s.prospects;
    let (ww, wh) = window(s);
    let z = s.zoom();
    let (w, h) = (((ww / z) - 64.0).clamp(560.0, 820.0), ((wh / z) - 64.0).clamp(420.0, 820.0));

    let head = row().w_full().gap(12.0).items_start()
        .child(col().grow(1.0).min_w(0.0).gap(2.0)
            .child(label(&p.name, type_::TITLE, t.foreground).wrap().role("heading"))
            .child(label([p.category.as_deref(), p.city.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(", "), type_::SM, t.muted_foreground)))
        .child(icon_button(t, "prospect-close", &icons::X, "Close", false).on_press(|s: &mut App| s.prospects.selected = None));

    let mut body = col().w_full().gap(10.0).child(head);
    if !p.signal_kinds.is_empty() {
        let mut flags = row().w_full().gap(6.0).flex_wrap();
        let mut kinds = p.signal_kinds.clone();
        kinds.sort_by_key(|k| flag_rank(k));
        for kind in &kinds { let (ink, soft) = flag_tone(t, kind); flags = flags.child(badge(t, flag_name(kind), ink, soft, None)); }
        body = body.child(flags);
    }
    body = body.child(section(t, "Business"))
        .child(info(t, "Address", p.address.clone(), None))
        .child(info(t, "Phone", p.phone.clone(), None))
        .child(info(t, "Website", p.website.as_deref().map(host), p.website.clone()))
        .child(info(t, "Public email", p.public_email.clone(), None));
    for social in p.socials.iter().filter(|s| s.url.is_some()).take(6) {
        let name = match social.network.as_str() { "x" => "X".to_string(), n => { let mut c = n.chars(); c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default() } };
        body = body.child(info(t, &name, social.url.as_deref().map(host), social.url.clone()));
    }
    if let Some(check) = &p.website_check {
        let mut seen = Vec::new();
        seen.push(if check.reachable { "answers" } else { "does not answer" }.to_string());
        if let Some(y) = check.copyright_year { seen.push(format!("last updated around {y}")); }
        for (on, what) in [(check.booking, "online booking"), (check.ordering, "online ordering"), (check.menu, "a menu"), (check.checkout, "a shop checkout")] { if on { seen.push(format!("has {what}")); } }
        if !check.ads.is_empty() { seen.push(format!("advertising tags: {}", check.ads.join(", "))); }
        body = body.child(section(t, "Website, as OpenRecord read it")).child(label(format!("The site {}.", seen.join(", ")), type_::SM_13, t.foreground).wrap());
    } else if p.website.is_some() {
        body = body.child(section(t, "Website")).child(label("Not checked yet. Use Check websites on the list.", type_::SM_13, t.muted_foreground));
    }
    body = body.child(section(t, "People the website names"));
    if p.people.is_empty() {
        body = body.child(label(if p.checked_at.is_some() { "None found on its home, team, about or contact pages." } else { "Check the website to find them." }, type_::SM_13, t.muted_foreground));
    }
    for person in p.people.iter().take(12) {
        let detail = [person.role.clone(), person.email.clone()].into_iter().flatten().collect::<Vec<_>>().join(", ");
        let mut line = row().w_full().gap(12.0).min_h(30.0).center_y()
            .child(col().grow(1.0).min_w(0.0).child(label(&person.name, type_::SM_MEDIUM, t.foreground)).children((!detail.is_empty()).then(|| label(detail, type_::XS, t.muted_foreground))));
        if let Some(url) = person.linkedin.clone() {
            line = line.child(label("LinkedIn", type_::SM_13, t.primary_ink).key(format!("prospect-person-{}", person.name)).role("link").focusable(true)
                .cursor(rune::Cursor::Pointer).on_press_tx(move |s: &mut App, tx| s.open_source(&url, tx)));
        }
        body = body.child(line);
    }

    // Stage, then contact permission, then the email draft.
    let stages: Vec<(&str, bool)> = ["NEW", "RESEARCHING", "READY", "CONTACTED", "REPLIED", "WON", "LOST"].iter().map(|st| (stage_name(st), p.stage == *st)).collect();
    let (pid, revision) = (p.id.clone(), p.revision);
    body = body.child(section(t, "Stage"))
        .child(segmented(t, "prospect-stage", &stages, move |s: &mut App, i| {
            let stage = ["NEW", "RESEARCHING", "READY", "CONTACTED", "REPLIED", "WON", "LOST"][i];
            let notes = s.prospects.notes.text.clone();
            s.prospect_action("stage", json!({ "prospectId": pid, "revision": revision, "stage": stage, "notes": notes }));
        }))
        .child(field(t, "prospect-notes", "Notes", &v.notes, w - 64.0, |s| &mut s.prospects.notes));
    body = body.child(section(t, "Contact and permission"))
        .child(row().gap(12.0).flex_wrap()
            .child(field(t, "prospect-email", "Contact email", &v.email, 280.0, |s| &mut s.prospects.email))
            .child(field(t, "prospect-consent", "How they agreed to hear from you", &v.consent, 300.0, |s| &mut s.prospects.consent)))
        .child(label(format!("Now: {}. An email on a public website is not permission to send.", state_name(&p.contact_state)), type_::XS, t.muted_foreground).wrap());
    let mut controls = row().gap(6.0).flex_wrap();
    for (state, title) in [("RESEARCH_ONLY", "Save for research"), ("OPTED_IN", "They opted in"), ("SUPPRESSED", "Never email")] {
        controls = controls.child(action(t, &format!("prospect-contact-{state}"), title, "contact",
            json!({ "prospectId": p.id, "email": v.email.text.trim(), "state": state, "note": v.consent.text.trim(), "revision": p.contact_revision }), v.busy, Variant::Outline));
    }
    body = body.child(controls)
        .child(section(t, "Email for your approval"))
        .child(field(t, "outreach-subject", "Subject", &v.subject, w - 64.0, |s| &mut s.prospects.subject))
        .child(field(t, "outreach-body", "Message", &v.body, w - 64.0, |s| &mut s.prospects.body))
        .child(row().gap(8.0)
            .child(action(t, "outreach-prepare", "Save draft for approval", "draft", json!({ "prospectId": p.id, "subject": v.subject.text, "body": v.body.text }), v.busy, Variant::Primary))
            .child(button(t, "prospect-ask-email", "Ask agent to write it", Variant::Ghost).on_press({
                let (id, name) = (p.id.clone(), p.name.clone());
                move |s: &mut App| { s.prospects.selected = None; s.ask_agent(&format!("Read prospect {id} ({name}) with read_prospects: its flags, website check and the people it names. Write a short, specific first email from us that offers help with what it most clearly needs, and save it with prepare_outreach_email for my approval. Do not claim permission to contact.")) }
            })));
    if let Some(error) = &v.error { body = body.child(label(error, type_::XS, t.wrong).wrap()); }

    let frame = shadows(
        col().key("prospect-dialog").role("dialog").label(p.name.clone()).w(w).h(h).radius(16.0).fill(t.background).border(1.0, t.border)
            .child(col().key(format!("prospect-dialog-scroll-{}", p.id)).w_full().h_full().child(body.padding(24.0)).scroll(ScrollSpec { stick_bottom: false })),
        &t.float_shadow,
    ).modal(true, |s: &mut App| s.prospects.selected = None);
    vec![
        el().key("prospect-scrim").absolute(0.0, 0.0).w_full().h_full().fill(Color::BLACK.alpha(0.45)).a11y_hidden(),
        el().key("prospect-layer").absolute(0.0, 0.0).w_full().h_full().padding(16.0).center().child(frame),
    ]
}

// ---------------------------------------------------------------- Monitoring and outreach

fn panel(_t: &Theme, key: &str) -> El {
    col().key(key.to_string()).w_full().max_w(760.0).gap(12.0).py(12.0)
}

fn monitors(s: &App, t: &Theme, data: &Workspace) -> El {
    let v = &s.prospects;
    let mut page = col().w_full().gap(16.0);
    if let Some(list) = v.list.as_ref().or_else(|| data.lists.first().map(|l| &l.id)) {
        let name = data.lists.iter().find(|l| &l.id == list).map(|l| l.name.as_str()).unwrap_or("this list");
        page = page.child(panel(t, "prospect-monitor-new")
            .child(label("Watch for new businesses", type_::SM_MEDIUM, t.foreground))
            .child(label(format!("Once a day OpenRecord searches again and adds new businesses to {name}. Write the search as \"dentist in Austin, US\": built in, no account needed."), type_::SM, t.muted_foreground).wrap())
            .child(row().gap(8.0).items_end()
                .child(field(t, "prospect-monitor-query", "Search", &v.query, 360.0, |s| &mut s.prospects.query))
                .child(action(t, "prospect-monitor-create", "Add, paused", "monitor", json!({ "listId": list, "query": v.query.text.trim() }), v.busy, Variant::Outline))));
    }
    for m in &data.monitors {
        page = page.child(panel(t, &format!("prospect-monitor-{}", m.id))
            .child(row().w_full().gap(12.0).center_y()
                .child(col().grow(1.0).min_w(0.0).gap(2.0)
                    .child(label(&m.query, type_::SM_MEDIUM, t.foreground))
                    .child(label(format!("{}. Last run: {}. Next: {}.", if m.enabled { "On" } else { "Paused" }, state_name(&m.last_status), crate::format::date(&m.next_run_at)), type_::XS, t.muted_foreground).wrap()))
                .child(action(t, &format!("prospect-monitor-toggle-{}", m.id), if m.enabled { "Pause" } else { "Turn on" }, "toggle", json!({ "id": m.id, "enabled": !m.enabled }), v.busy, Variant::Outline)))
            .children(m.last_error.as_ref().map(|e| label(e, type_::XS, t.wrong))));
    }
    if !data.signals.is_empty() {
        let mut recent = panel(t, "prospect-signals").child(label("Recent flags", type_::SM_MEDIUM, t.foreground));
        for signal in data.signals.iter().take(20) {
            let (ink, soft) = flag_tone(t, &signal.kind);
            recent = recent.child(row().w_full().gap(10.0).min_h(28.0).center_y()
                .child(label(&signal.name, type_::SM_13, t.foreground).grow(1.0).min_w(0.0).truncate())
                .child(badge(t, flag_name(&signal.kind), ink, soft, None))
                .child(label(crate::format::date(&signal.created_at), type_::XS, t.muted_foreground).w(90.0)));
        }
        page = page.child(recent);
    }
    page
}

fn outreach(s: &App, t: &Theme, data: &Workspace) -> El {
    let v = &s.prospects;
    let company = s.active_business().map(|b| b.name.clone()).unwrap_or_else(|| "This company".into());
    let sending = if data.email_connected {
        format!("Each card below is one email from {company} to one prospect. Approving queues those exact words. It sends only after that prospect has opted in, at most 20 a day. It is not a newsletter and it does not go to every business on a list.")
    } else {
        format!("Each card below is one email from {company} to one prospect. You can write and approve it before sending is connected. It sends only after that prospect has opted in. It is not a newsletter and it does not go to every business on a list.")
    };
    let mut page = col().w_full().gap(16.0)
        .child(panel(t, "outreach-setup")
            .child(label("Emails to prospects", type_::SM_MEDIUM, t.foreground))
            .child(label(sending, type_::SM, t.muted_foreground).wrap())
            .child(row().gap(12.0).flex_wrap().items_end()
                .child(field(t, "outreach-sender", "Sender email", &v.sender, 260.0, |s| &mut s.prospects.sender))
                .child(field(t, "outreach-postal", "Postal address (required in emails)", &v.address, 300.0, |s| &mut s.prospects.address)))
            .child(row().gap(8.0)
                .child(action(t, "outreach-save-sender", "Save sender", "sender", json!({ "sender": v.sender.text.trim(), "postalAddress": v.address.text.trim() }), v.busy, Variant::Outline))
                .child(button(t, "outreach-connect", "Connect email sending", Variant::Ghost).on_press(|s: &mut App| s.open_channel("resend")))));
    if s.channel_setup.is_some() {
        page = page.child(col().key("outreach-connect-setup").w_full().max_w(760.0).child(super::channel_setup::view(s, t)));
    }
    if data.messages.is_empty() {
        page = page.child(panel(t, "outreach-empty")
            .child(label("No emails yet", type_::SM_MEDIUM, t.foreground))
            .child(label("Open one business on Lists and save a draft for that business, or ask the agent to write one. A draft always belongs to that one prospect.", type_::SM, t.muted_foreground).wrap()));
    }
    for m in &data.messages {
        let known = data.prospects.iter().find(|p| p.id == m.prospect_id);
        let name = if !m.prospect_name.is_empty() { m.prospect_name.clone() } else { known.map(|p| p.name.clone()).unwrap_or_else(|| m.recipient.clone()) };
        let mut card = panel(t, &format!("outreach-message-{}", m.id))
            .child(row().w_full().gap(8.0).center_y()
                .child(label(format!("To {name}"), type_::SM_MEDIUM, t.foreground).grow(1.0).min_w(0.0).truncate())
                .child(badge(t, state_name(&m.status), t.muted_foreground, t.accent, None)))
            .child(label(format!("One email from {company} to {name}. The subject is the email's subject, not a report."), type_::XS, t.muted_foreground).wrap())
            .child(label(format!("Subject: {}", m.subject), type_::SM_13, t.foreground).wrap())
            .child(label(format!("To {} · from {}", m.recipient, m.sender), type_::XS, t.muted_foreground).wrap());
        if let Some(p) = known {
            card = card.child(label(format!("Their permission: {}. An address on their website is not permission to send.", state_name(&p.contact_state)), type_::XS, t.muted_foreground).wrap());
        }
        card = card.child(label(&m.body, type_::SM_13, t.foreground).wrap().selectable(true));
        if let Some(error) = &m.failure { card = card.child(label(error, type_::XS, t.wrong).wrap()); }
        let mut buttons = row().gap(6.0);
        if let Some(p) = known {
            let id = p.id.clone();
            buttons = buttons.child(button(t, &format!("outreach-open-{}", m.id), "Open this business", Variant::Outline).on_press(move |s: &mut App| s.open_prospect(&id)));
        }
        if m.status == "DRAFT" { buttons = buttons.child(action(t, &format!("outreach-approve-{}", m.id), "Approve this email", "approve", json!({ "id": m.id }), v.busy, Variant::Primary)); }
        if ["DRAFT", "APPROVED"].contains(&m.status.as_str()) { buttons = buttons.child(action(t, &format!("outreach-cancel-{}", m.id), "Cancel", "cancel", json!({ "id": m.id }), v.busy, Variant::Ghost)); }
        page = page.child(card.child(buttons));
    }
    page
}
