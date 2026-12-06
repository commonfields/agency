//! AI search: how the business shows up when buyers ask AI models about its
//! category, asked on the team's own connected subscriptions. The score, how often and where it is named, the trend,
//! each engine, the competitors named instead, every question, the sources the
//! answers lean on, what the AI searched for, and the gaps, each with the work
//! that closes it one press away.

use rune::{Cursor, El, col, el, row};

use crate::ai_search::{AiSearch, Report, source_kind};
use crate::icons;
use crate::state::{App, Load, Page};
use crate::theme::{Theme, type_};
use crate::ui::charts::{Trend, area_trend};
use crate::ui::kit::{self, Column, column};
use crate::ui::widgets::{Variant, badge, button, empty_state_page, empty_viewport_room, failure, ico, label, skeleton};

/// Visibility and accuracy: the chips between the breadcrumbs and the sheet,
/// drawn as Analytics draws its section chips.
fn tabs(s: &App, t: &Theme) -> El {
    let mut r = row().key("ai-tabs").w_full().min_h(28.0).pb(8.0).gap(4.0).flex_wrap().role("tablist").label("AI Reach");
    for (page, name) in [(Page::AiSearch, "Visibility"), (Page::AiAnswers, "Accuracy"), (Page::AiDiscovery, "Discovery")] {
        let on = s.page == page;
        let hover_key = format!("ai-tab:{}", page.key());
        let hovered = s.row_hover.as_deref() == Some(hover_key.as_str());
        let mut chip = row()
            .key(format!("ai-tab-{}", page.key()))
            .h(24.0)
            .px(6.0)
            .radius(6.0)
            .center()
            .role("tab")
            .label(name)
            .checked(on)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .motion(crate::ui::widgets::CONTROL)
            .on_hover_change(crate::ui::widgets::track_hover(hover_key))
            .on_press(move |s: &mut App| {
                if s.page != page {
                    s.show_page(page);
                }
            })
            .child(label(name, if on { type_::XS_MEDIUM } else { type_::XS }, if on { t.foreground } else { t.muted_foreground }));
        chip = if on || hovered { chip.fill(t.hover_tint) } else { chip.hover(t.hover_tint) };
        r = r.child(chip);
    }
    r
}

/// The Discovery tab: measured AI answer checks and AI-referred visits, over the chosen period.
pub fn discovery(s: &App, t: &Theme) -> El {
    col().w_full().gap(20.0).child(crate::ui::overview::periods(s, t)).child(match &s.insights {
        Load::Ready(i) => crate::ui::overview::answers(s, t, i),
        Load::Failed(e) => failure(t, "ai-discovery-failed", e, |s: &mut App| s.refresh()),
        _ => col().w_full().gap(16.0).child(skeleton(t, 1)).child(skeleton(t, 2)),
    })
}

/// The page: the tabs, then one sheet that fills the panel. Visibility and
/// Discovery scroll inside it; accuracy keeps its own list scrolling.
pub fn shell(s: &App, t: &Theme) -> El {
    let scroll = |key: &str, body: El| col().key(key.to_string()).w_full().grow(1.0).min_h(0.0).child(col().w_full().pt(20.0).px(28.0).pb(28.0).child(body)).scroll(rune::ScrollSpec { stick_bottom: false });
    let inner = match s.page {
        Page::AiAnswers => col().key("ai-accuracy").w_full().grow(1.0).min_h(0.0).pt(20.0).px(28.0).pb(16.0).child(crate::ui::issues::view(s, t)),
        // Measured AI answer checks and AI-referred visits, as Analytics drew them in its own tab.
        Page::AiDiscovery => scroll("ai-discovery-scroll", discovery(s, t)),
        _ => scroll("ai-visibility-scroll", view(s, t)),
    };
    // Straight on the content panel under the tabs, as Analytics is: no sheet behind it.
    let sheet = col().key("ai-sheet").w_full().grow(1.0).min_h(0.0).child(inner);
    col().key("ai-shell").w_full().h_full().min_h(0.0).px(20.0).child(tabs(s, t)).child(sheet)
}

pub fn view(s: &App, t: &Theme) -> El {
    let page = match &s.ai_search {
        Load::Ready(p) => p,
        Load::Failed(e) => return col().w_full().gap(24.0).child(header(s, t, None)).child(failure(t, "ai-search-failed", e, |s: &mut App| s.refresh())),
        _ => return col().w_full().gap(24.0).child(header(s, t, None)).child(skeleton(t, 4)),
    };
    let mut c = col().key("ai-search").w_full().gap(24.0).child(header(s, t, Some(page)));
    if !page.tracking.enabled {
        c = c.child(kit::callout(
            t,
            "ai-search-off",
            t.partial,
            "Connect an AI subscription to check AI search".into(),
            "The questions are asked on your own AI subscriptions through the bridge: Codex, Claude Code, Cursor or CLIProxy, each with its own web search. Connect one in Settings, Agent. Answers already saved still show below.".into(),
            Some(button(t, "ai-search-connect", "Open Settings", Variant::Outline).on_press(|s: &mut App| s.open_settings(crate::state::SettingsPage::Agent))),
        ));
    }
    let Some(r) = &page.report else {
        let (title, body) = if page.tracking.running {
            ("Asking your AI subscriptions", "The tracked questions are being asked now. Results appear here as the answers come in, usually within a few minutes.")
        } else if page.tracking.prompts.is_empty() {
            ("No questions to track yet", "Confirm the business's setup, or ask the agent to save the buyer questions to track. Then run the first check.")
        } else {
            ("No AI answers yet", "Run the first check: each tracked question is asked on each connected AI subscription, and the answers are kept so the trend builds week by week.")
        };
        return c.child(empty_state_page("ai-search-empty-shell", empty_viewport_room(s), t, "ai-search-empty", title, body, run_button(s, t, page)));
    };
    c = c.child(headline(t, r)).child(trend(s, t, r)).child(leaderboard(s, t, r, page));
    c = c.child(kit::responsive_cols(s, vec![engines(t, r), searched(t, r)]));
    c = c.child(questions(t, r));
    c = c.child(sources(t, r));
    if !r.content_gaps.is_empty() {
        c = c.child(gaps(t, r, &page.brand));
    }
    c.child(label(page.method.clone(), type_::XS, t.muted_foreground).wrap().max_w(760.0)).child(el().h(72.0))
}

fn header(s: &App, t: &Theme, page: Option<&AiSearch>) -> El {
    let mut actions = row().gap(8.0).center_y();
    let days = s.ai_search_days;
    actions = actions.child(kit::text_tabs(
        t,
        "ai-search-days",
        [7, 28, 90]
            .into_iter()
            .map(|d| (format!("{d} days"), d == days, Box::new(move |s: &mut App| s.set_ai_search_days(d)) as Box<dyn Fn(&mut App)>))
            .collect(),
    ));
    if let Some(p) = page {
        if let Some(b) = run_button(s, t, p) {
            actions = actions.child(b);
        }
    }
    let sub = match page.map(|p| &p.tracking) {
        Some(tr) if tr.running => "Asking the tracked questions now…".to_string(),
        Some(tr) => match (&tr.last_run_at, tr.enabled) {
            (Some(last), _) => format!("Last checked {}.", crate::format::relative(Some(last), crate::format::now())),
            (None, true) => "Not checked yet.".into(),
            (None, false) => String::new(),
        },
        None => String::new(),
    };
    row()
        .w_full()
        .gap(16.0)
        .center_y()
        .child(el().grow(1.0).min_w(0.0).children((!sub.is_empty()).then(|| label(sub, type_::XS, t.muted_foreground).truncate())))
        .child(actions)
}

/// "Check now", which says so while the questions are being asked.
fn run_button(s: &App, t: &Theme, p: &AiSearch) -> Option<El> {
    if !p.tracking.enabled || p.tracking.prompts.is_empty() {
        return None;
    }
    let busy = p.tracking.running || s.ai_search_starting;
    let spin = ico(&icons::LOADER, 14.0, t.primary_foreground);
    let b = button(t, "ai-search-run", if busy { "Checking…" } else { "Check now" }, Variant::Primary)
        .label(if busy { "Asking the tracked questions" } else { "Ask the tracked questions now" })
        .help(format!("Asks {} questions on {}", p.tracking.prompts.len(), p.engines.iter().map(|e| e.label.as_str()).collect::<Vec<_>>().join(", ")))
        .disabled(busy)
        .on_press(|s: &mut App| s.run_ai_search());
    Some(if busy && !s.prefs.reduce_motion { row().gap(6.0).center_y().child(spin.looping(rune::LoopSpec::rotation(1.4))).child(b) } else { b })
}

fn pct(x: Option<f64>) -> String {
    x.map(|v| format!("{v:.0}%")).unwrap_or_else(|| "–".into())
}

/// The four numbers at the top.
fn headline(t: &Theme, r: &Report) -> El {
    let h = &r.headline;
    // The change between the first and last day in the period, when there are two.
    let change = match (r.trend.first().and_then(|d| d.visibility_score), r.trend.last().and_then(|d| d.visibility_score)) {
        (Some(a), Some(b)) if r.trend.len() > 1 => Some(b - a),
        _ => None,
    };
    let score_foot = match change {
        Some(d) if d.abs() >= 1.0 => format!("{}{d:.0} points this period", if d > 0.0 { "+" } else { "" }),
        _ => format!("Out of 100, over {} answers", r.answers),
    };
    kit::tiles(vec![
        kit::tile(t, "ai-score", "Visibility score", h.visibility_score.map(|v| format!("{v:.0}")).unwrap_or_else(|| "–".into()), None, Some(score_foot)),
        kit::tile(t, "ai-mentioned", "Named in answers", pct(h.mentioned.share), None, Some(format!("{} of {} answers", h.mentioned.n, h.mentioned.d))),
        kit::tile(
            t,
            "ai-position",
            "Average position",
            h.average_position.map(|p| format!("#{p:.1}")).unwrap_or_else(|| "–".into()),
            None,
            Some(if h.average_position.is_some() { "Among the brands named".into() } else { "Not named yet".into() }),
        ),
        kit::tile(t, "ai-own-site", "Your site cited", pct(h.answers_citing_own_site.share), None, Some(format!("{} of {} answers use it as a source", h.answers_citing_own_site.n, h.answers_citing_own_site.d))),
    ])
}

fn trend(s: &App, t: &Theme, r: &Report) -> El {
    let dates: Vec<String> = r.trend.iter().map(|d| d.day.clone()).collect();
    let values: Vec<Option<f64>> = r.trend.iter().map(|d| d.visibility_score).collect();
    let named: Vec<Option<f64>> = r.trend.iter().map(|d| (d.answers > 0).then(|| d.brand_mentioned as f64 / d.answers as f64 * 100.0)).collect();
    let body = if r.trend.len() < 2 {
        label("The trend starts with the second check. \"Check now\" adds one.", type_::SM_13, t.muted_foreground).wrap()
    } else {
        area_trend(s, t, Trend::new("ai-trend", "Visibility score", &dates, &values, t.chart.tone(0)).compare(&named, "Named in answers (%)".into()).percent().height(220.0))
    };
    kit::panel(t, "ai-trend-panel", "Visibility over time", Some("The score each day it was checked, with the share of answers that named you.".into()), None, 0.0, body)
}

fn score_cell(t: &Theme, v: Option<f64>) -> El {
    let v = v.unwrap_or(0.0);
    let tone = if v >= 60.0 { t.supported } else if v >= 25.0 { t.partial } else { t.wrong };
    row()
        .gap(8.0)
        .center_y()
        .child(row().w(56.0).h(6.0).radius(3.0).fill(t.foreground.alpha(0.06)).child(el().w_frac((v / 100.0).clamp(0.0, 1.0) as f32).h_full().radius(3.0).fill(tone)))
        .child(label(format!("{v:.0}"), type_::XS.features("'tnum' 1"), t.foreground))
}

fn engines(t: &Theme, r: &Report) -> El {
    const COLS: [Column; 4] = [column("Model", 0.0, false), column("Score", 104.0, false), column("Named", 64.0, true), column("Position", 64.0, true)];
    let rows = r
        .engines
        .iter()
        .map(|e| {
            vec![
                kit::text(t, e.engine.clone()),
                score_cell(t, e.visibility_score),
                kit::num(t, pct(e.brand_mentioned.share)),
                kit::faint(t, e.average_position.map(|p| format!("#{p:.1}")).unwrap_or_else(|| "–".into())),
            ]
        })
        .collect();
    kit::panel(t, "ai-engines", "By AI model", Some("Each model answers differently: where you show up and where you don't.".into()), None, 0.0, kit::table(t, "ai-engines-table", &COLS, rows))
}

/// Every brand the answers named, most prominent first: you, the competitors
/// you track, and those the answers put forward that you had not named.
fn leaderboard(s: &App, t: &Theme, r: &Report, page: &AiSearch) -> El {
    const COLS: [Column; 6] = [column("#", 28.0, false), column("Brand", 0.0, false), column("Score", 104.0, false), column("Named", 64.0, true), column("Named first", 84.0, true), column("Position", 64.0, true)];
    let found = |name: &str| page.competitors_found.iter().any(|f| f.name == name);
    let rows: Vec<Vec<El>> = r
        .share_of_voice
        .iter()
        .take(15)
        .enumerate()
        .map(|(i, b)| {
            let ink = if b.is_business { t.foreground } else { t.foreground.alpha(0.92) };
            let mut name = row().gap(8.0).center_y().min_w(0.0)
                .child(crate::ui::agent::brand_logo(s, t, &b.brand, b.is_business, 16.0))
                .child(label(b.brand.clone(), if b.is_business { type_::SM_MEDIUM } else { type_::SM_13 }, ink).truncate());
            if b.is_business {
                name = name.child(badge(t, "You", t.supported, t.supported_soft, None));
            } else if found(&b.brand) {
                name = name.child(badge(t, "Found in answers", t.muted_foreground, t.accent, None).help("The answers put this brand forward; you had not named it as a competitor"));
            }
            vec![
                label(format!("{}", i + 1), type_::XS.features("'tnum' 1"), if b.is_business { t.foreground } else { t.muted_foreground }),
                name,
                score_cell(t, b.visibility_score),
                kit::num(t, pct(b.answers.share)),
                kit::faint(t, b.named_first.to_string()),
                kit::faint(t, b.average_position.map(|p| format!("#{p:.1}")).unwrap_or_else(|| "–".into())),
            ]
        })
        .collect();
    let mut body = col().w_full().gap(12.0);
    body = body.child(if rows.is_empty() { label("No brands were named in these answers.", type_::SM_13, t.muted_foreground) } else { kit::table(t, "ai-leaderboard-table", &COLS, rows) });
    if !page.competitors_found.is_empty() {
        let names: Vec<String> = page.competitors_found.iter().map(|f| f.name.clone()).collect();
        let ask = format!(
            "AI answers to our tracked questions also put forward {} as options, beside the competitors we track. Check which of them really compete with {} for the same buyers, and propose adding those to our tracked competitors (with their websites), so we measure against them and ask about them too.",
            names.join(", "),
            page.brand
        );
        body = body.child(
            row()
                .key("ai-found")
                .w_full()
                .gap(12.0)
                .items_center()
                .child(label(format!("{} brands found in the answers are not tracked yet.", names.len()), type_::XS, t.muted_foreground).wrap().grow(1.0).min_w(0.0))
                .child(button(t, "ai-found-track", "Track them", Variant::Outline).on_press(move |s: &mut App| s.ask_agent(&ask))),
        );
    }
    let mine = r.share_of_voice.iter().position(|b| b.is_business);
    let sub = match mine {
        Some(i) => format!("You rank #{} of {} brands named in these answers.", i + 1, r.share_of_voice.len()),
        None => format!("You were not named; {} other brands were.", r.share_of_voice.len()),
    };
    kit::panel(t, "ai-leaderboard", "Leaderboard", Some(sub), None, 0.0, body)
}

fn questions(t: &Theme, r: &Report) -> El {
    const COLS: [Column; 4] = [column("Question buyers ask", 0.0, false), column("Score", 104.0, false), column("Named", 64.0, true), column("Named instead", 220.0, false)];
    let mut list: Vec<_> = r.per_question.iter().collect();
    list.sort_by(|a, b| a.visibility_score.unwrap_or(0.0).total_cmp(&b.visibility_score.unwrap_or(0.0)));
    let rows = list
        .into_iter()
        .map(|q| {
            let mut instead: Vec<_> = q.competitors.iter().collect();
            instead.sort_by(|a, b| b.1.cmp(a.1));
            let names = instead.iter().take(3).map(|(n, _)| n.as_str()).collect::<Vec<_>>().join(", ");
            vec![
                label(q.prompt.clone(), type_::SM_13, t.foreground).wrap().max_lines(2),
                score_cell(t, q.visibility_score),
                kit::num(t, format!("{}/{}", q.brand_mentioned.n, q.brand_mentioned.d)),
                label(if names.is_empty() { "–".into() } else { names }, type_::XS, t.muted_foreground).truncate(),
            ]
        })
        .collect();
    kit::panel(t, "ai-questions", "Questions", Some("Weakest first: where buyers ask and you are missing.".into()), None, 0.0, kit::table(t, "ai-questions-table", &COLS, rows))
}

fn sources(t: &Theme, r: &Report) -> El {
    let c = &r.citations;
    let mut list = col().w_full().gap(2.0);
    for (k, d) in c.top_domains.iter().take(10).enumerate() {
        let (ink, soft) = match d.owner.as_str() {
            "OWNED" => (t.supported, t.supported_soft),
            "COMPETITOR" => (t.wrong, t.wrong_soft),
            _ => (t.muted_foreground, t.accent),
        };
        let tag = match d.owner.as_str() {
            "OWNED" => "Yours".to_string(),
            "COMPETITOR" => d.competitor.clone().map(|c| format!("{c}'s")).unwrap_or_else(|| "Competitor".into()),
            _ => source_kind(&d.source_type).to_string(),
        };
        let url = format!("https://{}", d.domain);
        list = list.child(
            row()
                .key(format!("ai-source-{k}"))
                .w_full()
                .h(34.0)
                .px(8.0)
                .gap(10.0)
                .radius(8.0)
                .center_y()
                .hover(t.hover_tint)
                .cursor(Cursor::Pointer)
                .role("link")
                .help(url.clone())
                .on_press_tx(move |s: &mut App, tx| s.open_source(&url, tx))
                .child(label(d.domain.clone(), type_::SM_13, t.foreground).truncate().grow(1.0).min_w(0.0))
                .child(badge(t, &tag, ink, soft, None))
                .child(label(d.citations.to_string(), type_::XS.features("'tnum' 1"), t.muted_foreground).w(28.0)),
        );
    }
    let sub = format!(
        "{} citations: {} to your site, {} to competitors'. Get onto the sites AI relies on to be named more.",
        c.total,
        pct(c.own_site.share),
        pct(c.competitor_sites.share)
    );
    kit::panel(t, "ai-sources", "Sources AI search relies on", Some(sub), None, 0.0, if c.top_domains.is_empty() { label("No sources were cited.", type_::SM_13, t.muted_foreground) } else { list })
}

fn searched(t: &Theme, r: &Report) -> El {
    let mut chips = row().w_full().gap(6.0).flex_wrap();
    for (k, q) in r.fan_out.iter().take(18).enumerate() {
        chips = chips.child(
            row()
                .key(format!("ai-searched-{k}"))
                .h(26.0)
                .px(10.0)
                .radius(13.0)
                .gap(6.0)
                .center_y()
                .border(1.0, t.border)
                .fill(t.card)
                .child(label(q.query.clone(), type_::XS, t.foreground).truncate().max_w(260.0))
                .children((q.answers > 1).then(|| label(format!("×{}", q.answers), type_::XS.features("'tnum' 1"), t.muted_foreground))),
        );
    }
    let body = if r.fan_out.is_empty() { label("The models did not report their searches for these answers.", type_::SM_13, t.muted_foreground).wrap() } else { chips };
    kit::panel(t, "ai-searched", "What the AI searched for", Some("The web searches the models ran while answering. Pages that rank for these get read and cited.".into()), None, 0.0, body)
}

/// Questions where competitors are named and you are not, each with the two
/// ways to close it: a page of your own that answers it, and the sources the
/// answers lean on.
fn gaps(t: &Theme, r: &Report, brand: &str) -> El {
    let mut list = col().w_full().gap(10.0);
    for (k, g) in r.content_gaps.iter().take(6).enumerate() {
        let page_ask = format!(
            "AI search answers to \"{}\" name {} but not {brand}. Draft a page on our site that answers that question better than what is cited ({}), using only facts we have approved. {}Prepare it as a change for me to approve.",
            g.prompt,
            if g.competitors_named.is_empty() { "competitors".into() } else { g.competitors_named.join(", ") },
            if g.sources_cited.is_empty() { "nothing was cited".into() } else { g.sources_cited.join(", ") },
            g.closest_own_page.as_ref().map(|p| format!("Our closest page is {p}: improve it if that fits better than a new page. ")).unwrap_or_default()
        );
        let pitch_ask = format!(
            "AI search answers to \"{}\" rely on {} and name {} instead of {brand}. Keep these as citation targets and plan how we get onto each (geo.citation_targets), most-cited first.",
            g.prompt,
            if g.sources_cited.is_empty() { "third-party pages".into() } else { g.sources_cited.join(", ") },
            if g.competitors_named.is_empty() { "competitors".into() } else { g.competitors_named.join(", ") },
        );
        let card = row()
            .key(format!("ai-gap-{k}"))
            .w_full()
            .py(12.0)
            .gap(14.0)
            .items_start()
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(4.0)
                    .child(label(g.prompt.clone(), type_::SM_MEDIUM, t.foreground).wrap())
                    .child(label(format!("Named instead: {}", if g.competitors_named.is_empty() { "–".into() } else { g.competitors_named.join(", ") }), type_::XS, t.muted_foreground).wrap())
                    .children((!g.sources_cited.is_empty()).then(|| label(format!("Sources used: {}", g.sources_cited.join(", ")), type_::XS, t.muted_foreground).wrap())),
            )
            .child(
                col()
                    .gap(6.0)
                    .child(button(t, &format!("ai-gap-page-{k}"), "Write the page", Variant::Primary).on_press(move |s: &mut App| s.ask_agent(&page_ask)))
                    .child(button(t, &format!("ai-gap-pitch-{k}"), "Get on the sources", Variant::Outline).on_press(move |s: &mut App| s.ask_agent(&pitch_ask))),
            );
        list = list.child(card);
    }
    kit::panel(
        t,
        "ai-gaps",
        "Where you are missing",
        Some("Buyers ask these, the answers name competitors, and you are not there yet. Each one can be closed with a page of yours or a place on the sources AI cites.".into()),
        None,
        0.0,
        list,
    )
}
