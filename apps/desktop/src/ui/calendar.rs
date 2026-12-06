//! The content calendar on the Campaigns page: one local week of what goes
//! out and when, across channels. Posts and account changes sit at their
//! time; campaign launches, reviews and deliverables sit on their day.
//! Single items are approved in the Inbox as before; "Approve the week"
//! schedules every item planned for a time still ahead, and nothing goes out
//! before its time.

use rune::{Color, El, col, el, row};

use crate::api::{Calendar, CalendarItem};
use crate::format;
use crate::state::{App, Load};
use crate::theme::{Theme, type_};
use crate::ui::kit;
use crate::ui::widgets::{Variant, button, label, skeleton, status_chip};

fn tone(t: &Theme, item: &CalendarItem) -> (&'static str, Color, Color) {
    if !item.action {
        return match item.kind.as_str() {
            "LAUNCH" => ("Launch", t.supported, t.supported_soft),
            "REVIEW" => ("Review", t.partial, t.partial_soft),
            _ => match item.status.as_str() {
                "DONE" => ("Done", t.supported, t.supported_soft),
                "BLOCKED" => ("Blocked", t.wrong, t.wrong_soft),
                _ => ("Due", t.muted_foreground, t.accent),
            },
        };
    }
    match item.status.as_str() {
        "PROPOSED" => ("Needs approval", t.review, t.review_soft),
        "SCHEDULED" => ("Scheduled", t.supported, t.supported_soft),
        "EXECUTING" => ("Going out", t.review, t.review_soft),
        "DONE" => ("Published", t.supported, t.supported_soft),
        "FAILED" => ("Failed", t.wrong, t.wrong_soft),
        "UNDOING" | "UNDONE" => ("Undone", t.muted_foreground, t.accent),
        _ => ("Planned", t.muted_foreground, t.accent),
    }
}

/// The platform's mark for an action; a campaign item has none.
fn mark(t: &Theme, item: &CalendarItem) -> El {
    let key = if item.action { item.channel.as_str() } else { "" };
    match crate::channel_marks::for_channel(key) {
        Some(i) => rune::icon(i, 14.0).color(t.foreground),
        None => el().size(14.0, 14.0),
    }
}

fn press_item(id: String) -> impl Fn(&mut App) + 'static {
    move |s: &mut App| s.calendar_pick_item(id.clone())
}

fn entry(t: &Theme, item: &CalendarItem, on: bool) -> El {
    let id = item.id.clone();
    let (word, ink, soft) = tone(t, item);
    let when = match item.at {
        Some(at) => format::local_day_time(at).1,
        None => "All day".into(),
    };
    let mut text = col().grow(1.0).min_w(0.0).gap(1.0).child(label(item.title.clone(), type_::SM_MEDIUM, t.foreground).truncate());
    let detail = match (&item.failure, item.text.is_empty()) {
        (Some(f), _) if item.status == "FAILED" => format!("Did not go out: {f}"),
        (_, false) => item.text.replace('\n', " "),
        _ => String::new(),
    };
    if !detail.is_empty() {
        text = text.child(label(detail, type_::XS11, t.muted_foreground).truncate());
    }
    row()
        .key(format!("cal-{}", item.id))
        .w_full()
        .gap(10.0)
        .px(8.0)
        .py(6.0)
        .radius(8.0)
        .center_y()
        .role("button")
        .label(item.title.clone())
        .checked(on)
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .fill(if on { t.accent } else { t.accent.alpha(0.0) })
        .hover(t.hover_tint)
        .on_press(press_item(id))
        .child(label(when, type_::XS.features("'tnum' 1"), t.muted_foreground).w(52.0))
        .child(mark(t, item))
        .child(text)
        .child(status_chip(t, word, ink, soft))
}

/// One item inside a day cell of the grid: a tinted card with a status bar on
/// its left, the time and platform on top and the title under it.
fn grid_entry(t: &Theme, item: &CalendarItem, on: bool) -> El {
    let id = item.id.clone();
    let (word, ink, soft) = tone(t, item);
    let when = match item.at {
        Some(at) => format::local_day_time(at).1,
        None => "All day".into(),
    };
    let detail = match &item.failure {
        Some(f) if item.status == "FAILED" => format!("Did not go out: {f}"),
        _ => String::new(),
    };
    let body = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .px(6.0)
        .py(5.0)
        .child(
            row()
                .w_full()
                .gap(4.0)
                .center_y()
                .child(label(when, type_::XS11.features("'tnum' 1"), t.muted_foreground).grow(1.0).min_w(0.0).truncate())
                .child(mark(t, item)),
        )
        .child(label(item.title.clone(), type_::XS_MEDIUM, t.foreground).wrap().max_lines(3))
        .child(label(word, type_::XS11, ink).truncate())
        .children((!detail.is_empty()).then(|| label(detail, type_::XS11, t.muted_foreground).wrap().max_lines(2)));
    row()
        .key(format!("cal-g-{}", item.id))
        .w_full()
        .items_stretch()
        .radius(6.0)
        .clip_rounded(6.0)
        .fill(if on { t.card } else { soft })
        .border(1.0, if on { ink } else { ink.alpha(0.0) })
        .role("button")
        .label(item.title.clone())
        .checked(on)
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .on_press(press_item(id))
        .child(el().w(3.0).fill(ink))
        .child(body)
}

/// The week as a grid: a header row of days over seven equal columns, with
/// one-point lines between cells (the gaps show the border colour behind).
fn grid(s: &App, t: &Theme, now: i64, cal: &Calendar, open_day: &str) -> El {
    let today = format::local_day_time(now).0;
    let days: Vec<String> = (0..7).map(|i| format::local_day_time(cal.start + i * 86_400 + 12 * 3600).0).collect();
    let mut head = row().w_full().gap(1.0);
    let mut cells = row().w_full().gap(1.0).items_stretch();
    for day in &days {
        let is_today = *day == today;
        let date = day.get(8..10).and_then(|d| d.parse::<u32>().ok()).map(|d| d.to_string()).unwrap_or_default();
        let number = if is_today {
            row().size(22.0, 22.0).radius(11.0).center().fill(t.primary).child(label(date, type_::XS_MEDIUM.features("'tnum' 1"), t.primary_foreground))
        } else {
            row().h(22.0).center_y().child(label(date, type_::XS_MEDIUM.features("'tnum' 1"), t.foreground))
        };
        let picked = day == open_day;
        let day_key = day.clone();
        head = head.child(
            row()
                .key(format!("cal-head-{day}"))
                .w(0.0)
                .grow(1.0)
                .min_w(0.0)
                .gap(6.0)
                .center_y()
                .px(8.0)
                .py(6.0)
                .fill(if picked { t.accent } else { t.card })
                .role("button")
                .label(format!("Open {}", format::weekday(day)))
                .checked(picked)
                .focusable(true)
                .cursor(rune::Cursor::Pointer)
                .hover(t.hover_tint)
                .on_press(move |s: &mut App| s.calendar_pick_day(day_key.clone()))
                .child(label(format::weekday(day), type_::XS, t.muted_foreground))
                .child(number),
        );
        let items: Vec<&CalendarItem> = cal.items.iter().filter(|x| x.day == *day).collect();
        let day_key = day.clone();
        let mut cell = col()
            .key(format!("cal-cell-{day}"))
            .w(0.0)
            .grow(1.0)
            .min_w(0.0)
            .min_h(132.0)
            .gap(4.0)
            .padding(4.0)
            .fill(if picked { t.accent } else { t.card })
            .role("button")
            .label(format!("Show {}", format::weekday(day)))
            .focusable(true)
            .cursor(rune::Cursor::Pointer)
            .on_press(move |s: &mut App| s.calendar_pick_day(day_key.clone()));
        for item in items {
            let on = s.calendar_item.as_deref() == Some(item.id.as_str());
            cell = cell.child(grid_entry(t, item, on));
        }
        cells = cells.child(cell);
    }
    col()
        .key("cal-grid")
        .w_full()
        .gap(1.0)
        .radius(8.0)
        .clip_rounded(8.0)
        .fill(t.border)
        .border(1.0, t.border)
        .child(head)
        .child(cells)
}

fn week(s: &App, t: &Theme, now: i64, cal: &Calendar) -> El {
    let today = format::local_day_time(now).0;
    let mut days = col().key("cal-days").w_full().gap(14.0);
    for i in 0..7 {
        // Noon of each day lands on the right local date across a daylight saving change.
        let day = format::local_day_time(cal.start + i * 86_400 + 12 * 3600).0;
        let items: Vec<&CalendarItem> = cal.items.iter().filter(|x| x.day == day).collect();
        let heading = format!("{} {}", format::weekday(&day), format::short_day(&day));
        let day_key = day.clone();
        let mut block = col()
            .key(format!("cal-day-{day}"))
            .w_full()
            .gap(6.0)
            .child(
                label(if day == today { format!("{heading}, today") } else { heading.clone() }, type_::XS_MEDIUM, if day == today { t.foreground } else { t.muted_foreground })
                    .role("button")
                    .label(format!("Open {heading}"))
                    .focusable(true)
                    .cursor(rune::Cursor::Pointer)
                    .on_press(move |s: &mut App| s.calendar_pick_day(day_key.clone())),
            );
        if items.is_empty() {
            block = block.child(kit::faint(t, "Nothing planned"));
        }
        for item in items {
            block = block.child(entry(t, item, s.calendar_item.as_deref() == Some(item.id.as_str())));
        }
        days = days.child(block);
    }
    days
}

fn shown_day(s: &App, now: i64, cal: &Calendar) -> String {
    let days: Vec<String> = (0..7).map(|i| format::local_day_time(cal.start + i * 86_400 + 12 * 3600).0).collect();
    if let Some(d) = s.calendar_day.as_ref().filter(|d| days.iter().any(|x| x == *d)) {
        return d.clone();
    }
    let today = format::local_day_time(now).0;
    if days.iter().any(|d| d == &today) { today } else { days.into_iter().next().unwrap_or_default() }
}

fn campaign_of(item: &CalendarItem) -> Option<String> {
    if item.action {
        return None;
    }
    let id = item.id.split(':').next().unwrap_or("");
    (!id.is_empty()).then(|| id.to_string())
}

/// The open day's list, and the open item's text with the things you can do to it.
fn work(s: &App, t: &Theme, now: i64, cal: &Calendar, day: &str) -> El {
    let items: Vec<&CalendarItem> = cal.items.iter().filter(|x| x.day == day).collect();
    let heading = format!("{} {}", format::weekday(day), format::short_day(day));
    let mut list = col().key("cal-day-list").w_full().grow(1.0).min_w(0.0).gap(4.0)
        .child(label(heading.clone(), type_::SM_MEDIUM, t.foreground));
    if items.is_empty() {
        let day_name = heading.clone();
        list = list
            .child(kit::faint(t, "Nothing planned"))
            .child(
                button(t, "cal-plan-day", "Plan this day", Variant::Outline)
                    .self_start()
                    .on_press(move |s: &mut App| s.ask_agent(&format!("Plan one post for {day_name} on the content calendar. Give it a time that day, write it, and leave it ready for me to approve."))),
            );
    }
    for item in &items {
        list = list.child(entry(t, item, s.calendar_item.as_deref() == Some(item.id.as_str())));
    }
    let open = s.calendar_item.as_ref().and_then(|id| cal.items.iter().chain(cal.unscheduled.iter()).find(|i| &i.id == id));
    let detail = match open {
        Some(item) => item_detail(s, t, now, item),
        None => col()
            .key("cal-detail-empty")
            .w_full()
            .gap(6.0)
            .child(label("Choose an item", type_::SM_MEDIUM, t.foreground))
            .child(label("Open a day, then an item, to read it, approve it, or open the campaign it belongs to.", type_::SM_13, t.muted_foreground).wrap()),
    };
    let wide = kit::analytics_width(s) >= 720.0;
    let detail = col().key("cal-detail").min_w(0.0).child(detail);
    let detail = if wide { detail.w(320.0) } else { detail.w_full() };
    if wide {
        row().key("cal-work").w_full().gap(20.0).items_start().child(list).child(detail)
    } else {
        col().key("cal-work").w_full().gap(16.0).child(list).child(detail)
    }
}

fn item_detail(s: &App, t: &Theme, now: i64, item: &CalendarItem) -> El {
    let (word, ink, soft) = tone(t, item);
    let when = match item.at {
        Some(at) => {
            let (day, time) = format::local_day_time(at);
            format!("{} at {time}", format::short_day(&day))
        }
        None => format::short_day(&item.day),
    };
    let channel = item.channel.replace('_', " ");
    let mut body = col()
        .w_full()
        .gap(8.0)
        .child(row().w_full().gap(8.0).center_y().child(label(item.title.clone(), type_::SM_MEDIUM, t.foreground).wrap().grow(1.0).min_w(0.0)).child(status_chip(t, word, ink, soft)))
        .child(label(format!("{when}{}", if channel.is_empty() { String::new() } else { format!(" · {channel}") }), type_::XS, t.muted_foreground));
    if !item.text.is_empty() {
        body = body.child(label(item.text.clone(), type_::SM_13, t.foreground).wrap().selectable(true));
    }
    if let Some(f) = item.failure.as_ref().filter(|_| item.status == "FAILED") {
        body = body.child(label(format!("Did not go out: {f}"), type_::XS, t.wrong).wrap());
    }
    let mut actions = row().gap(8.0).flex_wrap();
    if item.action && item.status == "PROPOSED" && item.at.is_some_and(|at| at > now) {
        let id = item.id.clone();
        let title = if s.calendar_approving { "Scheduling…" } else { "Approve this" };
        actions = actions.child(button(t, "cal-approve-one", title, Variant::Primary).disabled(s.calendar_approving).on_press(move |s: &mut App| s.approve_calendar(vec![id.clone()])));
    }
    if let Some(id) = campaign_of(item) {
        actions = actions.child(button(t, "cal-open-campaign", "Open campaign", Variant::Outline).on_press(move |s: &mut App| s.open_campaign(&id)));
    }
    if let Some(url) = item.url.clone().filter(|u| u.starts_with("http://") || u.starts_with("https://")) {
        actions = actions.child(button(t, "cal-open-link", "Open link", Variant::Outline).on_press(move |s: &mut App| s.browser_open_page(&url)));
    }
    let ask = format!(
        "On the content calendar, \"{}\" is {} on {}. {} Read it, change whatever I ask, and leave it ready for me to approve.",
        item.title,
        word.to_lowercase(),
        when,
        item.text
    );
    actions = actions.child(button(t, "cal-ask", "Ask the agent", Variant::Ghost).on_press(move |s: &mut App| s.ask_agent(&ask)));
    body.child(actions)
}

pub fn panel(s: &App, t: &Theme) -> El {
    let now = format::now();
    let start = format::week_start(now, s.calendar_week);
    let (from_day, _) = format::local_day_time(start);
    let (to_day, _) = format::local_day_time(start + 6 * 86_400 + 12 * 3600);
    let sub = format!(
        "{} to {}{}. Posts and account changes at their time, campaign dates on their day.",
        format::short_day(&from_day),
        format::short_day(&to_day),
        if s.calendar_week == 0 { ", this week" } else { "" }
    );
    let week_now = s.calendar_week;
    let mut nav = row().gap(6.0).center_y().child(
        button(t, "cal-prev", "Previous week", Variant::Ghost).on_press(move |s: &mut App| s.calendar_go(week_now - 1)),
    );
    if week_now != 0 {
        nav = nav.child(button(t, "cal-this", "This week", Variant::Ghost).on_press(|s: &mut App| s.calendar_go(0)));
    }
    nav = nav.child(button(t, "cal-next", "Next week", Variant::Ghost).on_press(move |s: &mut App| s.calendar_go(week_now + 1)));

    let body = match &s.calendar {
        Load::Ready(cal) => {
            let planned = cal.planned(now).len();
            let mut c = col().w_full().gap(16.0);
            if planned > 0 {
                let title = if s.calendar_approving {
                    "Scheduling…".to_string()
                } else {
                    format!("Approve {planned} planned {}", if planned == 1 { "item" } else { "items" })
                };
                c = c.child(
                    row()
                        .w_full()
                        .gap(12.0)
                        .center_y()
                        .child(label("Each goes out at its time. You can cancel any before then.", type_::XS, t.muted_foreground).grow(1.0).wrap())
                        .child(button(t, "cal-approve", &title, Variant::Primary).on_press(|s: &mut App| s.approve_planned())),
                );
            }
            let day = shown_day(s, now, cal);
            // Seven columns need room; a narrow panel keeps the day-by-day list.
            c = c.child(if kit::analytics_width(s) >= 640.0 { grid(s, t, now, cal, &day) } else { week(s, t, now, cal) });
            c = c.child(work(s, t, now, cal, &day));
            if !cal.unscheduled.is_empty() {
                let n = cal.unscheduled.len();
                let mut waiting = col()
                    .key("cal-unscheduled")
                    .w_full()
                    .gap(6.0)
                    .child(label(format!("No time yet: {n}"), type_::XS_MEDIUM, t.muted_foreground));
                for item in cal.unscheduled.iter().take(8) {
                    waiting = waiting.child(entry(t, item, s.calendar_item.as_deref() == Some(item.id.as_str())));
                }
                waiting = waiting.child(
                    button(t, "cal-plan", "Ask the agent to place these in the week", Variant::Outline)
                        .self_start()
                        .on_press(|s: &mut App| s.ask_agent("Place the posts that have no time yet into this week's content calendar: read the calendar, spread them so no two go out the same day, and prepare each with its time for me to approve.")),
                );
                c = c.child(waiting);
            }
            c
        }
        Load::Failed(e) => kit::note(t, e.clone()),
        _ => skeleton(t, 2),
    };
    kit::panel(t, "cp-calendar", "Content calendar", Some(sub), Some(nav), 0.0, body)
}
