//! UGC: a library of public creator posts to research, as one page with its
//! own filter sidebar (posts, brands, creators and saved research; post type,
//! brand type, platform, hook, style, creator size and brand, each with its
//! count), a grid of portrait posts, and a post opened as a popup over it.
//!
//! The agent works from the same library through its ugc.* tools: "Ask
//! agent" hands it the post or brand, and "Save" keeps a post as research
//! evidence it can read back. Figures are the library's; OpenRecord keeps a
//! copy of each answer, so a filter seen before shows at once and Refresh
//! asks the library again.

use std::collections::BTreeSet;

use rune::{Color, El, ScrollSpec, SurfaceFit, col, el, row};

use crate::icons;
use crate::state::{App, Load};
use crate::theme::{Theme, shadows, type_};
use crate::ugc::{CatalogPost, Facet, FacetCount, Section, Sort, Example, Report, UgcResearch, compact, watch_kind_title, WATCH_KINDS};
use crate::ui::widgets::{
    Variant, button, empty_state_page, empty_viewport_room, failure, field_input, ico, icon_button, label,
    nav_highlight, page_header, skeleton, track_hover,
};

const RESEARCH_REQUEST: &str = "Compare UGC formats using formats.compare for these public TikTok post links or creator handles:\n\n";
const RAIL: f32 = 232.0;
const CARD_W: f32 = 196.0;
const CARD_H: f32 = 336.0;

/// The whole panel in the Settings dialog's frame: a slim icon column for the
/// library's parts and the filters sit on the sidebar colour, and the section
/// itself on an inset panel beside them.
pub fn view(s: &App, t: &Theme) -> El {
    let section = s.ugc_catalog.section;
    let content = col()
        .key(format!("ugc-scroll-{section:?}"))
        .w_full()
        .h_full()
        .child(col().w_full().px(28.0).pt(24.0).pb(40.0).child(match section {
            Section::Posts => posts_view(s, t),
            Section::Brands => brands_view(s, t),
            Section::Creators => creators_view(s, t),
            Section::Working => working_view(s, t),
            Section::Saved => research_view(s, t),
        }))
        .scroll(ScrollSpec { stick_bottom: false });
    // Straight on the content panel beside the filters: no sheet behind it.
    let inset = col().key("ugc-inset").grow(1.0).min_w(0.0).h_full().child(content);
    row().key("ugc").w_full().h_full().min_h(0.0).padding(8.0).gap(8.0).child(post_filters(s, t)).child(inset)
}

/// The library's parts, then the post filters (only while posts are shown).
fn post_filters(s: &App, t: &Theme) -> El {
    let v = &s.ugc_catalog;
    let page = v.page.ready().or(v.shown.as_ref());
    let total = page.map(|p| p.count);
    let mut rail = col().w_full().gap(2.0).px(4.0).pt(4.0).pb(24.0);
    let brands = v.brands.ready().map(|b| b.count).or(page.map(|p| p.facets.category.len() as f64));
    let creators = v.creators.ready().map(|c| c.count);
    let saved = s.ugc.ready().map(|r| r.reports.len() as f64);
    for (section, icon, name, count) in [
        (Section::Posts, &icons::LAYOUT_GRID, "Posts", if v.query.is_filtered() { None } else { total }),
        (Section::Brands, &icons::BUILDING, "Brands", brands),
        (Section::Creators, &icons::USERS, "Creators", creators),
        (Section::Working, &icons::GAUGE, "Working", s.ugc_catalog.working.ready().map(|w| w.outliers.len() as f64)),
        (Section::Saved, &icons::BOOKMARK_PLUS, "Saved research", saved),
    ] {
        let key = format!("ugc-nav-{section:?}");
        rail = rail.child(rail_row(s, t, &key, Some(icon), name, count, v.section == section)
            .on_press(move |s: &mut App| s.show_ugc_section(section)));
    }
    if v.section != Section::Posts {
        return col().key("ugc-filters").w(RAIL).h_full().min_h(0.0).child(rail);
    }
    let facets = page.map(|p| &p.facets);
    let carousels = facets.and_then(|f| f.style.iter().find(|c| c.value == "Photo carousel")).map(|c| c.count);
    let post_types = [("video", total.zip(carousels).map(|(a, b)| a - b)), ("carousel", carousels)];
    rail = rail.child(group_title(t, "Post type", v.query.get(Facet::PostType).is_some()));
    for (value, count) in post_types {
        rail = rail.child(facet_row(s, t, Facet::PostType, value, if v.query.get(Facet::PostType).is_some() { None } else { count }));
    }
    rail = rail.child(group_title(t, "Brand type", v.query.get(Facet::BrandType).is_some()));
    for value in ["app", "product"] {
        rail = rail.child(facet_row(s, t, Facet::BrandType, value, None));
    }
    for (facet, title, shown) in [
        (Facet::Hook, "Hook type", 6),
        (Facet::Style, "Style", 6),
        (Facet::Platform, "Platform", 2),
        (Facet::CreatorSize, "Creator size", 4),
        (Facet::Brand, "Brand", 6),
    ] {
        let list: Vec<FacetCount> = facets.map(|f| sorted(f.of(facet))).unwrap_or_default();
        if list.is_empty() && v.query.get(facet).is_none() { continue; }
        rail = rail.child(group_title(t, title, v.query.get(facet).is_some()));
        let open = v.expanded.contains(title);
        let mut values: Vec<(String, Option<f64>)> = list.iter().take(if open { list.len() } else { shown }).map(|c| (c.value.clone(), Some(c.count))).collect();
        // The picked value stays in view even when it is past the first few.
        if let Some(picked) = v.query.get(facet) {
            if !values.iter().any(|(value, _)| value == picked) { values.insert(0, (picked.to_string(), None)); }
        }
        for (value, count) in values {
            rail = rail.child(facet_row(s, t, facet, &value, count));
        }
        if list.len() > shown {
            let more = if open { "Show fewer".to_string() } else { format!("Show {} more", list.len() - shown) };
            rail = rail.child(rail_row(s, t, &format!("ugc-more-{title}"), Some(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }), &more, None, false)
                .on_press(move |s: &mut App| {
                    if !s.ugc_catalog.expanded.remove(title) { s.ugc_catalog.expanded.insert(title); }
                }));
        }
    }
    col()
        .key("ugc-filters")
        .w(RAIL)
        .h_full()
        .min_h(0.0)
        .child(rail)
        .scroll(ScrollSpec { stick_bottom: false })
}

fn sorted(list: &[FacetCount]) -> Vec<FacetCount> {
    let mut list = list.to_vec();
    list.sort_by(|a, b| b.count.total_cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    list
}

fn group_title(t: &Theme, title: &str, active: bool) -> El {
    row().w_full().px(10.0).pt(16.0).pb(4.0).gap(6.0).center_y()
        .child(label(title, type_::XS, t.muted_foreground))
        .children(active.then(|| label("1", type_::COUNT, t.foreground).px(5.0).radius(6.0).fill(t.accent)))
}

/// One sidebar row in the main sidebar's own look: a name, a count on the right, the current one highlighted.
fn rail_row(s: &App, t: &Theme, key: &str, icon: Option<&'static rune::Icon>, name: &str, count: Option<f64>, active: bool) -> El {
    let mut r = row()
        .key(key.to_string())
        .w_full()
        .h(30.0)
        .px(10.0)
        .gap(8.0)
        .radius(7.0)
        .center_y()
        .role("button")
        .label(name.to_string())
        .checked(active)
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .on_hover_change(track_hover(key.to_string()));
    if let Some(icon) = icon {
        r = r.child(ico(icon, 15.0, if active { t.foreground } else { t.muted_foreground }));
    }
    r = r.child(label(name.to_string(), if active { type_::SM_MEDIUM } else { type_::SM_13 }, if active { t.foreground } else { t.sidebar_foreground }).truncate().grow(1.0).min_w(0.0));
    if let Some(n) = count {
        r = r.child(label(format_count(n), type_::XS, t.muted_foreground));
    }
    let hovered = s.row_hover.as_deref() == Some(key);
    nav_highlight(t, r, hovered, active)
}

fn facet_row(s: &App, t: &Theme, facet: Facet, value: &str, count: Option<f64>) -> El {
    let active = s.ugc_catalog.query.get(facet) == Some(value);
    let owned = value.to_string();
    rail_row(s, t, &format!("ugc-facet-{facet:?}-{value}"), None, &facet.value_title(value), count, active)
        .on_press(move |s: &mut App| s.toggle_ugc_filter(facet, &owned))
}

/// Whole counts with thousands separators, as the reference's sidebar shows them.
fn format_count(n: f64) -> String {
    let digits = format!("{:.0}", n.max(0.0));
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 { out.push(','); }
        out.push(c);
    }
    out
}

// ---------------------------------------------------------------- Posts

fn posts_view(s: &App, t: &Theme) -> El {
    let v = &s.ugc_catalog;
    let loading = matches!(v.page, Load::Loading);
    let page = v.page.ready().or(v.shown.as_ref());
    let input = field_input(&v.input, type_::SM, t)
        .key("ugc-catalog-input")
        .w_full()
        .placeholder("Search captions, hooks, brands or creators", t.muted_foreground)
        .label("Search posts")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.input)
        .on_submit(|s: &mut App, _| s.search_ugc_catalog());
    let search = row().h(32.0).grow(1.0).min_w(220.0).px(10.0).gap(8.0).center_y().radius(8.0).border(1.0, t.border)
        .child(ico(&icons::SEARCH, 15.0, t.muted_foreground))
        .child(input);
    let mut sorts = row().gap(2.0).padding(2.0).radius(8.0).fill(t.accent);
    for sort in Sort::ALL {
        let on = v.query.sort == sort;
        let b = button(t, &format!("ugc-sort-{sort:?}"), sort.title(), if on { Variant::Outline } else { Variant::Ghost }).checked(on)
            .on_press(move |s: &mut App| { s.ugc_catalog.query.sort = sort; s.load_ugc_catalog(false); });
        sorts = sorts.child(b);
    }
    let refresh = icon_button(t, "ugc-refresh-library", &icons::REFRESH_CW, "Refresh from the library", false)
        .on_press(|s: &mut App| s.load_ugc_catalog(true));
    let toolbar = row().w_full().gap(8.0).center_y().flex_wrap().child(search).child(sorts).child(refresh);

    // Industries as chips across the top, as in the reference.
    let mut industries = row().w_full().gap(6.0).flex_wrap();
    let picked = v.query.get(Facet::Industry);
    let all_on = picked.is_none();
    industries = industries.child(chip(t, "ugc-industry-all", "All", page.filter(|_| all_on).map(|p| p.count), all_on)
        .on_press(|s: &mut App| { s.ugc_catalog.query.clear(Facet::Industry); s.load_ugc_catalog(false); }));
    if let Some(p) = page {
        let mut list = sorted(&p.facets.industry);
        if let Some(value) = picked {
            if !list.iter().any(|c| c.value == value) { list.insert(0, FacetCount { value: value.to_string(), count: 0.0 }); }
        }
        for c in list {
            let on = picked == Some(c.value.as_str());
            let value = c.value.clone();
            industries = industries.child(chip(t, &format!("ugc-industry-{}", c.value), &c.value, (c.count > 0.0).then_some(c.count), on)
                .on_press(move |s: &mut App| s.toggle_ugc_filter(Facet::Industry, &value)));
        }
    }

    let mut status = row().w_full().gap(8.0).center_y().flex_wrap();
    if let Some(p) = page {
        let shown = p.posts.len();
        let words = if p.count as usize > shown {
            format!("Showing {shown} of {} posts. Narrow with the filters to see others.", format_count(p.count))
        } else {
            format!("{} posts", format_count(p.count))
        };
        status = status.child(label(words, type_::SM, t.muted_foreground));
    }
    for (facet, value) in &v.query.filters {
        let (facet, value) = (*facet, value.clone());
        status = status.child(chip(t, &format!("ugc-active-{facet:?}"), &format!("{} ×", facet.value_title(&value)), None, true)
            .on_press(move |s: &mut App| s.toggle_ugc_filter(facet, &value)));
    }
    if v.query.is_filtered() {
        status = status.child(button(t, "ugc-clear-filters", "Clear all", Variant::Ghost).on_press(App::clear_ugc_filters));
    }
    if loading {
        status = status.child(label("Loading collected posts…", type_::XS, t.muted_foreground));
    } else if page.is_some_and(|p| p.stale) {
        status = status.child(label("The library did not answer, so this is the last copy OpenRecord kept.", type_::XS, t.muted_foreground));
    }

    let body = match (&v.page, page) {
        (_, Some(p)) if !p.posts.is_empty() => grid(s, t, &p.posts).opacity(if loading { 0.55 } else { 1.0 }),
        (_, Some(_)) => empty_state_page("ugc-none-shell", 280.0, t, "ugc-none", "No posts match", "Try another search, or collect posts under Working.", None),
        (Load::Failed(_), None) => failure(t, "ugc-library-unavailable", "The post library did not answer. OpenRecord has no earlier copy of this search yet.", |s: &mut App| s.load_ugc_catalog(false)),
        _ => grid_skeleton(t),
    };
    let ask = button(t, "ugc-what-to-make", "What UGC should we make?", Variant::Primary).on_press(|s: &mut App| s.ask_agent(
        "What UGC should we make for this business? Find posts from brands like ours with ugc.catalog_search (filter by our industry or topic, and by brands we compete with), look at which hooks and styles reach furthest for the creator's size, read the three strongest with ugc.catalog_post, and check anything I saved under Saved research with read_research_evidence. Recommend three formats to test, each with a hook line, a shot list and the posts it is based on, cited."));
    let header = row().w_full().gap(16.0).items_start().justify_between().flex_wrap()
        .child(col().grow(1.0).min_w(280.0).child(page_header(t, "Creator posts", "TikTok and Instagram posts collected for this business. Open one, save it, or ask for an original test based on it.")))
        .child(ask);
    col().key("ugc-posts").w_full().gap(14.0)
        .child(header)
        .child(toolbar)
        .child(industries)
        .child(status)
        .child(body)
}

fn watch_placeholder(kind: usize) -> &'static str {
    match WATCH_KINDS.get(kind).copied() {
        Some("tiktok_account" | "instagram_account") => "@handle",
        Some("tiktok_search") => "A product or topic",
        Some("meta_page") => "Meta page id",
        Some("google_domain") => "domain.com",
        _ => "What to collect",
    }
}

fn working_heading(t: &Theme, title: &str) -> El {
    label(title, type_::SM_MEDIUM, t.foreground).mt(8.0)
}

fn working_view(s: &App, t: &Theme) -> El {
    let v = &s.ugc_catalog;
    let ask = button(t, "ugc-draft-tests", "Draft three tests", Variant::Primary).on_press(|s: &mut App| s.ask_agent(
        "Using ugc.outliers, ugc.format_stage and ugc.long_running_ads, recommend three original creator tests for this business. For each one give the hook to test, a shot list, the caption, and how we will measure it. Cite the collected posts or ads by their source link. Keep inspiration separate from evidence of sales."));
    let header = row().w_full().gap(16.0).items_start().justify_between().flex_wrap()
        .child(col().grow(1.0).min_w(280.0).child(page_header(t, "What is working", "Accounts, searches and ad pages you collect. Outlier hooks, format stage, and ads that have run 60 days.")))
        .child(ask);
    let mut kinds = row().gap(2.0).padding(2.0).radius(8.0).fill(t.accent).flex_wrap();
    for (index, kind) in WATCH_KINDS.iter().enumerate() {
        let on = v.watch_kind == index;
        kinds = kinds.child(button(t, &format!("ugc-kind-{kind}"), watch_kind_title(kind), if on { Variant::Outline } else { Variant::Ghost }).checked(on)
            .on_press(move |s: &mut App| s.ugc_catalog.watch_kind = index));
    }
    let input = field_input(&v.watch_input, type_::SM, t)
        .key("ugc-watch-target")
        .w_full()
        .placeholder(watch_placeholder(v.watch_kind), t.muted_foreground)
        .label("What to collect")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.watch_input)
        .on_submit(|s: &mut App, _| s.add_ugc_watch());
    let field = row().key("ugc-watch-field").h(32.0).grow(1.0).min_w(220.0).px(10.0).center_y().radius(8.0).border(1.0, t.border).child(input);
    let add = button(t, "ugc-watch-add", "Add", Variant::Outline).on_press(App::add_ugc_watch);
    let mut body = col().key("ugc-working").w_full().gap(14.0)
        .child(header)
        .child(kinds)
        .child(row().w_full().gap(8.0).center_y().child(field).child(add));
    match &v.working {
        Load::Failed(_) => {
            body = body.child(row().gap(10.0).center_y()
                .child(label("The collected posts could not be read.", type_::SM, t.muted_foreground))
                .child(button(t, "ugc-working-retry", "Try again", Variant::Outline).on_press(App::load_ugc_working)));
        }
        Load::Ready(page) => {
            body = body.child(working_heading(t, "Watches"));
            if page.watches.is_empty() {
                body = body.child(label("None yet. Add an account, a search, or an ad page, then collect.", type_::SM, t.muted_foreground));
            }
            for watch in &page.watches {
                let id = watch.id.clone();
                let pull_id = id.clone();
                let enabled = watch.enabled;
                let status = watch.last_error.clone().filter(|e| !e.is_empty()).or(watch.last_status.clone()).unwrap_or_else(|| "Not collected".into());
                body = body.child(row().w_full().gap(12.0).center_y()
                    .child(col().grow(1.0).min_w(0.0).gap(2.0)
                        .child(label(format!("{} · {}", watch_kind_title(&watch.kind), watch.target), type_::SM, t.foreground).truncate())
                        .child(label(status, type_::XS, t.muted_foreground).truncate()))
                    .child(button(t, &format!("ugc-watch-pull-{id}"), "Collect", Variant::Ghost).on_press(move |s: &mut App| s.pull_ugc_watch(pull_id.clone())))
                    .child(button(t, &format!("ugc-watch-on-{id}"), if enabled { "On" } else { "Off" }, if enabled { Variant::Outline } else { Variant::Ghost })
                        .on_press(move |s: &mut App| s.set_ugc_watch_enabled(id.clone(), !enabled))));
            }
            body = body.child(working_heading(t, "Outlier hooks"));
            if page.outliers.is_empty() {
                body = body.child(label("None yet. A multiple needs three counted posts from the same account.", type_::SM, t.muted_foreground));
            }
            for post in &page.outliers {
                let open = post.clone();
                let multiple = post.view_multiple.map(|n| format!("{n:.1}× usual")).unwrap_or_else(|| "Reach unknown".into());
                body = body.child(row().w_full().gap(12.0).center_y()
                    .child(label(format!("{} · {} · {multiple}", post.hook.as_deref().unwrap_or("Hook"), post.creator.as_deref().unwrap_or("account")), type_::SM, t.foreground).truncate().grow(1.0).min_w(0.0))
                    .child(button(t, &format!("ugc-outlier-{}", post.slug), "Open", Variant::Ghost).on_press(move |s: &mut App| s.open_ugc_post(open.clone()))));
            }
            body = body.child(working_heading(t, "Format stage"));
            if page.stages.is_empty() {
                body = body.child(label("Not enough collected posts to call a stage.", type_::SM, t.muted_foreground));
            }
            for stage in &page.stages {
                let multiple = stage.median_multiple.map(|n| format!(" · {n:.1}×")).unwrap_or_default();
                body = body.child(label(format!("{} · {} · {:.0} accounts · {:.0} posts{multiple}", stage.hook, stage.stage, stage.accounts, stage.posts), type_::SM, t.foreground));
            }
            body = body.child(working_heading(t, "Long-running ads"));
            if page.ads.is_empty() {
                body = body.child(label("None collected that have run 60 days.", type_::SM, t.muted_foreground));
            }
            for ad in &page.ads {
                let running = if ad.running { "still running" } else { "ended" };
                body = body.child(label(format!("{} · {:.0} days · {running} · {}", ad.network, ad.days, ad.text.as_deref().unwrap_or("No copy")), type_::SM, t.foreground).wrap());
            }
        }
        _ => body = body.child(label("Loading…", type_::SM, t.muted_foreground)),
    }
    body
}

fn chip(t: &Theme, key: &str, name: &str, count: Option<f64>, on: bool) -> El {
    let mut c = row().key(key.to_string()).h(28.0).px(10.0).gap(6.0).center_y().radius(14.0)
        .border(1.0, if on { t.foreground.alpha(0.4) } else { t.border })
        .fill(if on { t.accent } else { t.background })
        .hover(t.accent)
        .role("button").label(name.to_string()).checked(on).focusable(true).cursor(rune::Cursor::Pointer)
        .child(label(name.to_string(), type_::XS_MEDIUM, t.foreground));
    if let Some(n) = count {
        c = c.child(label(format_count(n), type_::XS, t.muted_foreground));
    }
    c
}

fn grid(s: &App, t: &Theme, posts: &[CatalogPost]) -> El {
    let mut cards = row().key("ugc-grid").w_full().gap(12.0).flex_wrap();
    for post in posts {
        cards = cards.child(card(s, t, post, CARD_W, CARD_H));
    }
    cards
}

fn grid_skeleton(t: &Theme) -> El {
    let mut cards = row().key("ugc-grid-loading").w_full().gap(12.0).flex_wrap();
    for i in 0..12 {
        cards = cards.child(el().key(format!("ugc-ghost-{i}")).w(CARD_W).h(CARD_H).radius(10.0).fill(t.accent));
    }
    cards
}

/// A post as the reference draws it: the cover filling a portrait card, its
/// views at the top, the brand and creator at the bottom. The whole card opens it.
fn card(s: &App, t: &Theme, post: &CatalogPost, w: f32, h: f32) -> El {
    let v = &s.ugc_catalog;
    let mut card = col()
        .key(format!("ugc-card-{}", post.slug))
        .w(w)
        .h(h)
        .radius(10.0)
        .clip_rounded(10.0)
        .fill(t.accent)
        .role("button")
        .label(format!("Open post by {}", post.brand.as_deref().unwrap_or("a brand")))
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .press_scale(0.98);
    if let Some(pixels) = v.cover(post.cover_url.as_ref()) {
        card = card.pixels_fit(pixels, SurfaceFit::Fill);
    }
    let mut top = row().w_full().padding(8.0).gap(6.0).justify_between().center_y();
    if let Some(views) = post.views {
        top = top.child(overlay_tag(&format!("▶ {}", compact(views))));
    }
    // Small cards (the popup's "More like this") keep only the views.
    if w < 150.0 {
    } else if post.is_carousel() {
        top = top.child(overlay_tag("Carousel"));
    } else if let Some(sec) = post.duration_sec {
        top = top.child(overlay_tag(&format!("{}s", sec.round())));
    }
    let mut middle = col().w_full().grow(1.0).padding(12.0).justify_center();
    if v.cover(post.cover_url.as_ref()).is_none() {
        let line = post.opening_line.as_deref().or(post.title.as_deref()).unwrap_or("");
        middle = middle.child(label(line.chars().take(140).collect::<String>(), type_::SM, t.muted_foreground).wrap().max_lines(6));
    }
    let who = match (&post.creator, post.followers) {
        (Some(c), Some(f)) => format!("@{c}, {} followers", compact(f)),
        (Some(c), None) => format!("@{c}"),
        _ => post.platform.clone().unwrap_or_default(),
    };
    let bottom = col().w_full().gap(2.0).px(10.0).pt(28.0).pb(10.0)
        .linear_gradient(std::f32::consts::PI, [(0.0, Color::BLACK.alpha(0.0)), (1.0, Color::BLACK.alpha(0.78))])
        .child(label(post.brand.as_deref().unwrap_or("Creator post"), type_::XS_MEDIUM, Color::WHITE).truncate())
        .child(label(who, type_::XS2, Color::WHITE.alpha(0.8)).truncate());
    let open = post.clone();
    card.child(top).child(middle).child(bottom).on_press(move |s: &mut App| s.open_ugc_post(open.clone()))
}

fn overlay_tag(text: &str) -> El {
    label(text, type_::XS_MEDIUM, Color::WHITE).px(6.0).py(2.0).radius(6.0).fill(Color::BLACK.alpha(0.55))
}

// ---------------------------------------------------------------- The post popup

/// Window size for fitting the popup: the measured window, else a default.
fn window(s: &App) -> (f32, f32) {
    if let Some(run) = rune::tooling::headless_run() {
        let sz = run.size();
        if sz.0 > 0.0 && sz.1 > 0.0 { return sz; }
    }
    if s.window.0 > 0.0 && s.window.1 > 0.0 { s.window } else { (1280.0, 800.0) }
}

/// The open post, over the library: the video or cover on the left, why it
/// worked on the right. Closed by Escape, the close button or a press outside.
pub fn post_dialog(s: &App, t: &Theme, post: &CatalogPost) -> Vec<El> {
    let (ww, wh) = window(s);
    let z = s.zoom();
    let (ww, wh) = (ww / z, wh / z);
    let h = (wh - 64.0).clamp(420.0, 760.0);
    let w = (ww - 64.0).clamp(640.0, 1120.0);
    let media_w = ((h - 16.0) * 9.0 / 16.0).min(w * 0.42).floor();
    let v = &s.ugc_catalog;

    let mut media = col().key("ugc-media").w(media_w).h_full().radius(10.0).clip_rounded(10.0).fill(Color::BLACK).center();
    if post.video_url.is_some() {
        // The native player is placed over this slot after the frame is drawn.
        media = media.child(el().key("ugc-video").w_full().h_full().label("Post video").role("img"));
    } else if let Some(pixels) = v.cover(post.cover_url.as_ref()) {
        media = media.pixels_fit(pixels, SurfaceFit::Fit);
    } else {
        media = media.padding(16.0).child(label("No video for this post. Open the original to view it.", type_::SM, Color::WHITE.alpha(0.7)).wrap());
    }

    let slug = post.slug.clone();
    let saved = v.saved_posts.contains(&post.slug);
    let saving = v.saving.as_deref() == Some(post.slug.as_str());
    let save = button(t, "ugc-save", if saved { "Saved" } else if saving { "Saving…" } else { "Save to research" }, Variant::Outline)
        .checked(saved)
        .on_press(move |s: &mut App| if !s.ugc_catalog.saved_posts.contains(&slug) { s.save_ugc_post(slug.clone()) });
    let slug = post.slug.clone();
    let ask = button(t, "ugc-ask", "Ask agent to adapt this", Variant::Primary).on_press(move |s: &mut App| {
        s.close_ugc_post();
        s.ask_agent(&format!("Read creator post {slug} with ugc.catalog_post, including its transcript, caption and figures. Explain why the hook works, then draft an original creator brief for this business: the hook to test, a shot list, the caption, and how we will measure it. Cite the post and keep inspiration separate from evidence of sales."));
    });
    let mut actions = row().gap(6.0).center_y().child(ask).child(save);
    if let Some(original) = post.source_url.clone().or_else(|| Some(post.url.clone())) {
        actions = actions.child(button(t, "ugc-original", "Open original", Variant::Ghost)
            .on_press_tx(move |s: &mut App, tx| { s.close_ugc_post(); s.open_source(&original, tx) }));
    }
    let title = [post.brand.as_deref(), post.hook.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(", ");
    let mut meta = Vec::new();
    if let Some(c) = &post.creator { meta.push(format!("@{c}")); }
    if let Some(p) = &post.platform { meta.push(p.clone()); }
    if let Some(d) = post.duration_sec { meta.push(format!("{}s", d.round())); }
    if let Some(d) = &post.published_at { meta.push(format!("posted {}", crate::format::date(d))); }
    let head = row().w_full().gap(12.0).items_start()
        .child(col().grow(1.0).min_w(0.0).gap(2.0)
            .child(label(if title.is_empty() { "Creator post".into() } else { title }, type_::BASE_MEDIUM, t.foreground).wrap().role("heading"))
            .child(label(meta.join(", "), type_::XS, t.muted_foreground).wrap()))
        .child(icon_button(t, "ugc-close", &icons::X, "Close", false).on_press(App::close_ugc_post));

    let n = |v: Option<f64>| v.map(compact).unwrap_or_else(|| "—".into());
    let reach = post.views_per_follower.map(|r| if r >= 10.0 { format!("{}×", format_count(r)) } else { format!("{r:.1}×") });
    let mut performance = col().w_full().gap(10.0).padding(16.0).radius(10.0).fill(t.accent)
        .child(label("Performance", type_::XS_MEDIUM, t.muted_foreground));
    if let Some(reach) = reach {
        performance = performance
            .child(row().gap(6.0).items_end().child(label(reach, rune::TextStyle::new(30.0, 600.0).lh(34.0), t.foreground)).child(label("reach", type_::SM, t.muted_foreground).pb(3.0)))
            .child(label(format!("{} views from the creator's {} followers", n(post.views), n(post.followers)), type_::XS, t.muted_foreground));
    } else {
        performance = performance.child(label(format!("{} views", n(post.views)), type_::TITLE, t.foreground));
    }
    let rate = |count: Option<f64>| match (count, post.views) { (Some(c), Some(v)) if v > 0.0 => format!("{:.2}%", c / v * 100.0), _ => String::new() };
    let mut stats = row().w_full().gap(8.0).flex_wrap();
    for (name, value, extra) in [
        ("Likes", post.likes, rate(post.likes)), ("Comments", post.comments, rate(post.comments)),
        ("Shares", post.shares, rate(post.shares)), ("Saves", post.saves, post.save_rate_pct.map(|r| format!("{r:.2}%")).unwrap_or_else(|| rate(post.saves))),
    ] {
        stats = stats.child(col().min_w(90.0).grow(1.0).gap(1.0)
            .child(label(n(value), type_::SM_MEDIUM, t.foreground))
            .child(label(if extra.is_empty() { name.to_string() } else { format!("{name}, {extra}") }, type_::XS2, t.muted_foreground)));
    }
    performance = performance.child(stats);

    let mut hook = col().w_full().gap(8.0).padding(16.0).radius(10.0).fill(t.accent)
        .child(label(if post.transcript.is_empty() { "Hook" } else { "Hook and transcript" }, type_::XS_MEDIUM, t.muted_foreground));
    let mut tags = row().gap(6.0).flex_wrap();
    for tag in [post.hook.as_deref(), post.style.as_deref(), post.creator_size.as_deref(), post.topic.as_deref()].into_iter().flatten() {
        tags = tags.child(label(tag, type_::XS, t.foreground).px(8.0).py(2.0).radius(10.0).border(1.0, t.border));
    }
    hook = hook.child(tags);
    if let Some(line) = &post.opening_line {
        hook = hook.child(label(format!("“{line}”"), type_::SM_MEDIUM, t.foreground).wrap());
    }
    if post.transcript.is_empty() {
        hook = hook.child(label("No speech in this post: the hook is on-screen text or the caption.", type_::XS, t.muted_foreground).wrap());
    } else {
        for line in post.transcript.iter().take(40) {
            hook = hook.child(row().w_full().gap(10.0).items_start()
                .child(label(format!("{:02}:{:02}", line.t as u64 / 60, line.t as u64 % 60), type_::XS, t.muted_foreground).w(36.0))
                .child(label(&line.text, type_::SM_13, t.foreground).wrap().grow(1.0).min_w(0.0)));
        }
    }
    let mut about = col().w_full().gap(8.0).padding(16.0).radius(10.0).fill(t.accent)
        .child(label("Caption", type_::XS_MEDIUM, t.muted_foreground))
        .child(label(post.caption.as_deref().unwrap_or("No caption."), type_::SM_13, t.foreground).wrap());
    if let Some(sound) = &post.sound {
        about = about.child(label(format!("Sound: {sound}"), type_::XS, t.muted_foreground).wrap());
    }
    let mut creator = col().w_full().gap(4.0).padding(16.0).radius(10.0).fill(t.accent)
        .child(label("Creator", type_::XS_MEDIUM, t.muted_foreground))
        .child(label(post.creator.as_ref().map(|c| format!("@{c}")).unwrap_or_else(|| "Unknown creator".into()), type_::SM_MEDIUM, t.foreground));
    let detail = [post.followers.map(|f| format!("{} followers", compact(f))), post.creator_size.clone(), post.region.clone()]
        .into_iter().flatten().collect::<Vec<_>>().join(", ");
    if !detail.is_empty() { creator = creator.child(label(detail, type_::XS, t.muted_foreground).wrap()); }
    if let Some(b) = &post.brand { creator = creator.child(label(format!("For {b}"), type_::XS, t.muted_foreground)); }

    let mut body = col().w_full().gap(12.0)
        .child(head)
        .child(actions)
        .child(performance)
        .child(row().w_full().gap(12.0).items_start()
            .child(col().w(0.0).grow(1.0).min_w(0.0).child(hook))
            .child(col().w(0.0).grow(1.0).min_w(0.0).gap(12.0).child(about).child(creator)));
    match &v.detail {
        Load::Loading => body = body.child(label("Loading the full post…", type_::XS, t.muted_foreground)),
        Load::Failed(_) => {
            let again = post.clone();
            body = body.child(row().gap(8.0).center_y()
                .child(label("The full post did not load.", type_::XS, t.muted_foreground))
                .child(button(t, "ugc-detail-retry", "Try again", Variant::Outline).on_press(move |s: &mut App| s.open_ugc_post(again.clone()))));
        }
        Load::Ready(d) if !d.related.is_empty() => {
            let mut more = row().w_full().gap(8.0).flex_wrap();
            for p in d.related.iter().take(8) {
                more = more.child(card(s, t, p, 108.0, 186.0));
            }
            body = body.child(label(format!("More like this: {}", post.hook.as_deref().unwrap_or("same hook")), type_::XS_MEDIUM, t.muted_foreground)).child(more);
        }
        _ => {}
    }
    body = body.child(label("Figures come from the public creator-post library and were current on the date shown. Views and engagement do not show sales.", type_::XS2, t.muted_foreground).wrap());

    let frame = shadows(
        row().key("ugc-post-dialog").role("dialog").label("Creator post").w(w).h(h).padding(8.0).gap(16.0)
            .radius(16.0).fill(t.background).border(1.0, t.border)
            .child(media)
            .child(col().key(format!("ugc-post-scroll-{}", post.slug)).grow(1.0).min_w(0.0).h_full().pr(8.0).pt(8.0)
                .child(body.pb(12.0)).scroll(ScrollSpec { stick_bottom: false })),
        &t.float_shadow,
    ).modal(true, |s: &mut App| s.close_ugc_post());
    vec![
        el().key("ugc-post-scrim").absolute(0.0, 0.0).w_full().h_full().fill(Color::BLACK.alpha(0.6)).a11y_hidden(),
        el().key("ugc-post-layer").absolute(0.0, 0.0).w_full().h_full().padding(16.0).center().child(frame),
    ]
}

// ---------------------------------------------------------------- Brands and creators

fn brands_view(s: &App, t: &Theme) -> El {
    let input = field_input(&s.ugc_catalog.brand_input, type_::SM, t).key("ugc-brand-search").w_full()
        .placeholder("Search brands or categories", t.muted_foreground).label("Search brands")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.brand_input).on_submit(|s: &mut App, _| s.load_ugc_brands());
    let search = row().h(32.0).w_full().max_w(520.0).px(10.0).gap(8.0).center_y().radius(8.0).border(1.0, t.border)
        .child(ico(&icons::SEARCH, 15.0, t.muted_foreground)).child(input);
    let mut page = col().key("ugc-brands").w_full().gap(14.0)
        .child(page_header(t, "Brands", "Brands with creator posts in the library. Open one to browse its posts, or ask the agent to compare its formats."))
        .child(search);
    match &s.ugc_catalog.brands {
        Load::Ready(data) => {
            let mut words = if data.count == 1.0 { "1 brand".to_string() } else { format!("{} brands", format_count(data.count)) };
            if (data.brands.len() as f64) < data.count { words.push_str(&format!(". Showing the top {}; search to find others.", data.brands.len())); }
            page = page.child(label(words, type_::SM, t.muted_foreground));
            let mut cards = row().w_full().gap(12.0).flex_wrap();
            for brand in &data.brands {
                let name = brand.name.clone();
                let ask = name.clone();
                let mut logo = el().w(36.0).h(36.0).radius(8.0).clip_rounded(8.0).fill(t.background);
                if let Some(px) = s.ugc_catalog.cover(brand.logo_url.as_ref()) { logo = logo.pixels_fit(px, SurfaceFit::Fill); }
                let numbers = [brand.posts.map(|p| format!("{} posts", format_count(p))), brand.median_views.map(|m| format!("{} median views", compact(m))),
                    brand.median_save_rate_pct.map(|r| format!("{r:.2}% saves")), brand.creators.map(|c| format!("{} creators", format_count(c)))]
                    .into_iter().flatten().collect::<Vec<_>>().join(", ");
                cards = cards.child(col().key(format!("ugc-brand-{}", brand.slug)).w(264.0).padding(14.0).gap(8.0).radius(10.0).fill(t.accent)
                    .child(row().gap(10.0).center_y().child(logo).child(col().grow(1.0).min_w(0.0)
                        .child(label(&brand.name, type_::SM_MEDIUM, t.foreground).truncate())
                        .child(label([brand.category.as_deref(), brand.kind.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(", "), type_::XS, t.muted_foreground).truncate())))
                    .child(label(brand.about.as_deref().unwrap_or(""), type_::XS, t.muted_foreground).wrap().max_lines(3))
                    .child(label(numbers, type_::XS, t.foreground).wrap())
                    .child(row().gap(6.0)
                        .child(button(t, &format!("ugc-brand-posts-{}", brand.slug), "View posts", Variant::Outline).on_press(move |s: &mut App| {
                            s.ugc_catalog.query = crate::ugc::CatalogQuery { sort: s.ugc_catalog.query.sort, ..Default::default() };
                            s.ugc_catalog.input.text.clear();
                            s.toggle_ugc_filter(Facet::Brand, &name);
                        }))
                        .child(button(t, &format!("ugc-brand-ask-{}", brand.slug), "Ask agent", Variant::Ghost).on_press(move |s: &mut App| {
                            s.ask_agent(&format!("Use ugc.catalog_search with category {ask:?}, then read its two or three strongest posts with ugc.catalog_post. Compare its hooks, styles and reach, cite the posts, and propose an original UGC test for this business."));
                        }))));
            }
            page.child(cards)
        }
        Load::Failed(_) => page.child(failure(t, "ugc-brands-failed", "The brand list did not load.", App::load_ugc_brands)),
        _ => page.child(skeleton(t, 3)),
    }
}

fn creators_view(s: &App, t: &Theme) -> El {
    let input = field_input(&s.ugc_catalog.creator_input, type_::SM, t).key("ugc-creator-search").w_full()
        .placeholder("Search creators by handle or niche", t.muted_foreground).label("Search creators")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.creator_input).on_submit(|s: &mut App, _| { s.ugc_catalog.creator_offsets.clear(); s.load_ugc_creators(0) });
    let search = row().h(32.0).w_full().max_w(520.0).px(10.0).gap(8.0).center_y().radius(8.0).border(1.0, t.border)
        .child(ico(&icons::SEARCH, 15.0, t.muted_foreground)).child(input);
    let mut page = col().key("ugc-creators").w_full().gap(14.0)
        .child(page_header(t, "Creators", "Creators behind the posts, with their reach. Shortlist the ones whose posts travel far for their size."))
        .child(search);
    match &s.ugc_catalog.creators {
        Load::Ready(data) => {
            let mut pager = row().gap(6.0);
            if data.offset > 0 {
                pager = pager.child(button(t, "ugc-creators-prev", "Previous", Variant::Outline).on_press(|s: &mut App| {
                    let back = s.ugc_catalog.creator_offsets.pop().unwrap_or(0); s.load_ugc_creators(back);
                }));
            }
            if let Some(next) = data.next_offset {
                let here = data.offset;
                pager = pager.child(button(t, "ugc-creators-next", "Next", Variant::Outline).on_press(move |s: &mut App| {
                    s.ugc_catalog.creator_offsets.push(here); s.load_ugc_creators(next);
                }));
            }
            page = page.child(row().w_full().justify_between().center_y().gap(8.0)
                .child(label(format!("{} creators, {}–{}", format_count(data.count), data.offset + 1, data.offset + data.creators.len()), type_::SM, t.muted_foreground))
                .child(pager));
            let mut cards = row().w_full().gap(12.0).flex_wrap();
            for c in &data.creators {
                let mut photo = el().w(40.0).h(40.0).radius(20.0).clip_rounded(20.0).fill(t.background);
                if let Some(px) = s.ugc_catalog.cover(c.photo_url.as_ref()) { photo = photo.pixels_fit(px, SurfaceFit::Fill); }
                let handle = c.handle.clone();
                let numbers = [c.followers.map(|f| format!("{} followers", compact(f))), c.posts.map(|p| format!("{} posts", format_count(p))),
                    c.views_per_post.map(|v| format!("{} views a post", compact(v)))].into_iter().flatten().collect::<Vec<_>>().join(", ");
                let mut actions = row().gap(6.0)
                    .child(button(t, &format!("ugc-creator-posts-{}", c.handle), "View posts", Variant::Outline).on_press(move |s: &mut App| {
                        s.ugc_catalog.query = crate::ugc::CatalogQuery { sort: s.ugc_catalog.query.sort, text: handle.clone(), ..Default::default() };
                        s.ugc_catalog.input = rune::TextEdit::new(&handle);
                        s.ugc_catalog.section = Section::Posts;
                        s.load_ugc_catalog(false);
                    }));
                if let Some(url) = c.profile_url.clone() {
                    actions = actions.child(button(t, &format!("ugc-creator-profile-{}", c.handle), "Profile", Variant::Ghost).on_press_tx(move |s: &mut App, tx| s.open_source(&url, tx)));
                }
                cards = cards.child(col().key(format!("ugc-creator-{}", c.handle)).w(264.0).padding(14.0).gap(8.0).radius(10.0).fill(t.accent)
                    .child(row().gap(10.0).center_y().child(photo).child(col().grow(1.0).min_w(0.0)
                        .child(label(format!("@{}", c.handle), type_::SM_MEDIUM, t.foreground).truncate())
                        .child(label([c.size.as_deref(), c.category.as_deref(), c.region.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(", "), type_::XS, t.muted_foreground).truncate())))
                    .children(c.bio.as_ref().filter(|b| !b.is_empty()).map(|b| label(b, type_::XS, t.muted_foreground).wrap().max_lines(2)))
                    .child(label(numbers, type_::XS, t.foreground).wrap())
                    .child(actions));
            }
            page.child(cards)
        }
        Load::Failed(_) => page.child(failure(t, "ugc-creators-failed", "The creator list did not load.", |s: &mut App| s.load_ugc_creators(0))),
        _ => page.child(skeleton(t, 3)),
    }
}

// ---------------------------------------------------------------- Saved research

fn research_view(s: &App, t: &Theme) -> El {
    let research = button(t, "ugc-research", "Research TikTok posts", Variant::Primary)
        .on_press(|s: &mut App| s.ask_agent(RESEARCH_REQUEST));
    let header = row()
        .w_full()
        .items_start()
        .justify_between()
        .gap(12.0)
        .flex_wrap()
        .child(page_header(
            t,
            "Saved research",
            "Posts you saved and comparisons the agent ran. The agent reads these back when it writes a brief.",
        ))
        .child(
            row()
                .gap(8.0)
                .flex_wrap()
                .child(
                    button(t, "ugc-refresh", "Refresh", Variant::Ghost).on_press(App::refresh_ugc),
                )
                .child(research),
        );
    let content = match &s.ugc {
        Load::Ready(data) if !data.reports.is_empty() => saved(s, t, data),
        Load::Ready(_) => empty_state_page(
            "ugc-empty-shell",
            empty_viewport_room(s),
            t,
            "ugc-empty",
            "No saved research yet",
            "Save posts from the library, or ask the agent to compare TikTok posts or creators. What you keep appears here.",
            None,
        ),
        Load::Failed(error) => failure(t, "ugc-failed", error, App::refresh_ugc),
        _ => skeleton(t, 3),
    };
    col()
        .key("ugc")
        .w_full()
        .gap(24.0)
        .child(header)
        .child(content)
}

fn saved(s: &App, t: &Theme, data: &UgcResearch) -> El {
    let browse = &s.ugc_browse;
    let report = data
        .reports
        .iter()
        .find(|r| browse.current(r))
        .unwrap_or(&data.reports[0]);
    let size = report.sample_size;
    let shown = report.examples.len();
    let summary = if shown < size {
        format!("{shown} examples from {size} posts")
    } else if size == 1 {
        "1 post".into()
    } else {
        format!("{size} posts")
    };
    let mut header = row()
        .w_full()
        .gap(12.0)
        .flex_wrap()
        .justify_between()
        .items_start()
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(4.0)
                .child(
                    label(&report.question, type_::SM_MEDIUM, t.foreground)
                        .wrap()
                        .role("heading"),
                )
                .child(label(
                    &format!("{summary}, {}", crate::format::date(&report.observed_at)),
                    type_::XS,
                    t.muted_foreground,
                )),
        );
    if let Some(request) = browse.brief_request(report) {
        let selected = browse.selected.len();
        header = header.child(
            button(
                t,
                "ugc-draft-brief",
                &format!("Draft brief ({selected})"),
                Variant::Primary,
            )
            .on_press(move |s: &mut App| s.ask_agent(&request)),
        );
    }

    let mut list = col().w_full().gap(0.0);
    let mut visible = 0;
    for post in &report.examples {
        if browse
            .hook
            .as_ref()
            .is_some_and(|hook| post.hook.as_ref() != Some(hook))
            || browse
                .style
                .as_ref()
                .is_some_and(|style| post.style.as_ref() != Some(style))
        {
            continue;
        }
        visible += 1;
        list = list.child(example(t, post, browse.selected.contains(&post.position)));
    }
    if visible == 0 {
        list = list.child(label(
            "No examples match these filters.",
            type_::SM,
            t.muted_foreground,
        ));
    }
    let mut content = col()
        .w_full()
        .gap(16.0)
        .child(header)
        .child(filters(s, t, report, true))
        .child(filters(s, t, report, false))
        .child(list);
    if let Some(note) = &report.note {
        content = content.child(label(note, type_::XS, t.muted_foreground).wrap());
    }

    if data.reports.len() > 1 {
        let mut history = col()
            .w_full()
            .gap(4.0)
            .child(label("Saved research", type_::SM_MEDIUM, t.foreground).role("heading"));
        for item in &data.reports {
            let item_id = item.id.clone();
            let key = format!("ugc-report-{item_id}");
            let current = report.id == item.id;
            history = history.child(
                row()
                    .key(key)
                    .w_full()
                    .px(8.0)
                    .py(8.0)
                    .gap(12.0)
                    .radius(6.0)
                    .fill(if current { t.accent } else { t.card.alpha(0.0) })
                    .hover(t.accent)
                    .role("button")
                    .label(&item.question)
                    .checked(current)
                    .focusable(true)
                    .cursor(rune::Cursor::Pointer)
                    .on_press(move |s: &mut App| {
                        if let Some(report) = s
                            .ugc
                            .ready()
                            .and_then(|data| data.reports.iter().find(|r| r.id == item_id))
                        {
                            s.ugc_browse.choose_report(report);
                        }
                    })
                    .child(
                        label(&item.question, type_::SM, t.foreground)
                            .grow(1.0)
                            .min_w(0.0)
                            .wrap(),
                    )
                    .child(label(
                        &crate::format::date(&item.observed_at),
                        type_::XS,
                        t.muted_foreground,
                    )),
            );
        }
        content = content.child(history);
    }
    content
}

fn format_name(code: &str) -> String {
    code.split('_')
        .enumerate()
        .map(|(i, word)| {
            let mut word = word.to_ascii_lowercase();
            if i == 0 {
                if let Some(first) = word.get_mut(..1) {
                    first.make_ascii_uppercase();
                }
            }
            word
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn filters(s: &App, t: &Theme, report: &Report, hooks: bool) -> El {
    let (key, all, active) = if hooks {
        ("hook", "All hooks", &s.ugc_browse.hook)
    } else {
        ("style", "All styles", &s.ugc_browse.style)
    };
    let choices: BTreeSet<&String> = report
        .examples
        .iter()
        .filter_map(|post| {
            if hooks {
                post.hook.as_ref()
            } else {
                post.style.as_ref()
            }
        })
        .collect();
    let mut filters = row()
        .key(format!("ugc-{key}-filters"))
        .w_full()
        .gap(6.0)
        .flex_wrap();
    for value in std::iter::once(None).chain(choices.into_iter().map(Some)) {
        let name = value.map_or_else(|| all.into(), |v| format_name(v));
        let selected = active.as_ref() == value;
        let value = value.cloned();
        filters = filters.child(
            button(
                t,
                &format!("ugc-{key}-{name}"),
                &name,
                if selected {
                    Variant::Outline
                } else {
                    Variant::Ghost
                },
            )
            .checked(selected)
            .on_press(move |s: &mut App| {
                let filter = if hooks {
                    &mut s.ugc_browse.hook
                } else {
                    &mut s.ugc_browse.style
                };
                *filter = value.clone();
            }),
        );
    }
    filters
}

fn example(t: &Theme, post: &Example, selected: bool) -> El {
    let mut formats = Vec::new();
    if let Some(hook) = &post.hook {
        formats.push(format_name(hook));
    }
    if let Some(style) = &post.style {
        formats.push(format_name(style));
    }
    let mut metrics = Vec::new();
    if let Some(views) = post.views {
        metrics.push(format!("{views:.0} views"));
    }
    if let Some(reach) = post.views_per_follower {
        metrics.push(format!("{reach}× followers"));
    }
    if let Some(rate) = post.save_rate_pct {
        metrics.push(format!("{rate}% saves"));
    }
    let account = post.account.as_deref().unwrap_or("Creator unknown");
    let position = post.position;
    let mut actions = row().gap(4.0).flex_wrap().child(
        button(
            t,
            &format!("ugc-select-{position}"),
            if selected { "Selected" } else { "Select" },
            Variant::Outline,
        )
        .checked(selected)
        .on_press(move |s: &mut App| s.ugc_browse.toggle(position)),
    );
    if let Some(url) = post
        .url
        .as_ref()
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
    {
        let url = url.clone();
        actions = actions.child(
            button(
                t,
                &format!("ugc-source-{position}"),
                "Open post",
                Variant::Ghost,
            )
            .on_press_tx(move |_: &mut App, tx| {
                let _ = tx.open_url(&url);
            }),
        );
    }
    let mut description = col()
        .gap(5.0)
        .min_w(0.0)
        .grow(1.0)
        .child(label(account, type_::SM_MEDIUM, t.foreground).wrap());
    if let Some(caption) = post.caption.as_ref().filter(|s| !s.is_empty()) {
        description = description.child(label(caption, type_::SM, t.foreground).wrap());
    }
    for line in [formats, metrics]
        .into_iter()
        .filter(|line| !line.is_empty())
    {
        description =
            description.child(label(&line.join(", "), type_::XS, t.muted_foreground).wrap());
    }
    col()
        .key(format!("ugc-example-{position}"))
        .w_full()
        .child(
            row()
                .w_full()
                .gap(12.0)
                .py(12.0)
                .items_start()
                .flex_wrap()
                .child(description)
                .child(actions),
        )
        .child(row().w_full().h(1.0).fill(t.border))
}
