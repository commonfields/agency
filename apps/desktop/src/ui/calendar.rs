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

fn entry(t: &Theme, item: &CalendarItem) -> El {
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
        .center_y()
        .child(label(when, type_::XS.features("'tnum' 1"), t.muted_foreground).w(52.0))
        .child(mark(t, item))
        .child(text)
        .child(status_chip(t, word, ink, soft))
}

fn week(t: &Theme, now: i64, cal: &Calendar) -> El {
    let today = format::local_day_time(now).0;
    let mut days = col().key("cal-days").w_full().gap(14.0);
    for i in 0..7 {
        // Noon of each day lands on the right local date across a daylight saving change.
        let day = format::local_day_time(cal.start + i * 86_400 + 12 * 3600).0;
        let items: Vec<&CalendarItem> = cal.items.iter().filter(|x| x.day == day).collect();
        let heading = format!("{} {}", format::weekday(&day), format::short_day(&day));
        let mut block = col()
            .key(format!("cal-day-{day}"))
            .w_full()
            .gap(6.0)
            .child(label(if day == today { format!("{heading}, today") } else { heading }, type_::XS_MEDIUM, if day == today { t.foreground } else { t.muted_foreground }));
        if items.is_empty() {
            block = block.child(kit::faint(t, "Nothing planned"));
        }
        for item in items {
            block = block.child(entry(t, item));
        }
        days = days.child(block);
    }
    days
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
            c = c.child(week(t, now, cal));
            if !cal.unscheduled.is_empty() {
                let n = cal.unscheduled.len();
                let mut waiting = col()
                    .key("cal-unscheduled")
                    .w_full()
                    .gap(6.0)
                    .child(label(format!("No time yet: {n}"), type_::XS_MEDIUM, t.muted_foreground));
                for item in cal.unscheduled.iter().take(5) {
                    waiting = waiting.child(entry(t, item));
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
