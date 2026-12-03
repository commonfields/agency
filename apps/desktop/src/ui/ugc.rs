use std::collections::BTreeSet;

use rune::{El, col, row};

use crate::state::{App, Load};
use crate::theme::{Theme, type_};
use crate::ugc::{CatalogPage, CatalogPlatform, CatalogPost, Example, Report, UgcResearch};
use crate::ui::widgets::{
    Variant, button, empty_state_page, empty_viewport_room, failure, field_input, label,
    page_header, skeleton,
};

const RESEARCH_REQUEST: &str = "Compare UGC formats using formats.compare for these public TikTok post links or creator handles:\n\n";

pub fn view(s: &App, t: &Theme) -> El {
    if let Some(post) = &s.ugc_catalog.selected { return post_detail(s, t, post); }
    let tab = |key: &str, name: &str, saved: bool| {
        let active = !s.ugc_catalog.brands_tab && s.ugc_catalog.saved == saved;
        button(
            t,
            key,
            name,
            if active {
                Variant::Outline
            } else {
                Variant::Ghost
            },
        )
        .checked(active)
        .on_press(move |app: &mut App| {
            app.ugc_catalog.brands_tab = false;
            app.ugc_catalog.saved = saved;
            if saved {
                app.refresh_ugc();
            } else if !matches!(app.ugc_catalog.page, Load::Ready(_) | Load::Loading) {
                app.load_ugc_catalog();
            }
        })
    };
    col()
        .w_full()
        .gap(16.0)
        .child(
            row()
                .gap(6.0)
                .child(tab("ugc-posts-tab", "Post library", false))
                .child(button(t, "ugc-brands-tab", "Brands", if s.ugc_catalog.brands_tab { Variant::Outline } else { Variant::Ghost }).on_press(|s: &mut App| { s.ugc_catalog.brands_tab = true; if !matches!(s.ugc_catalog.brands, Load::Ready(_) | Load::Loading) { s.load_ugc_brands(); } }))
                .child(tab("ugc-saved-tab", "Saved research", true)),
        )
        .child(if s.ugc_catalog.brands_tab {
            brands_view(s, t)
        } else if s.ugc_catalog.saved {
            research_view(s, t)
        } else {
            catalog_view(s, t)
        })
}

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
            "UGC",
            "Research creator posts and turn useful examples into a brief.",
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
            "No saved UGC research",
            "Start with a few TikTok post links or creator handles. When your agent saves its findings, the examples appear here.",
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
                    &format!("{summary} · {}", crate::format::date(&report.observed_at)),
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
            description.child(label(&line.join(" · "), type_::XS, t.muted_foreground).wrap());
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

fn catalog_view(s: &App, t: &Theme) -> El {
    let view = &s.ugc_catalog;
    let query = &view.query;
    let input = field_input(&view.input, type_::SM, t)
        .key("ugc-catalog-input")
        .w_full()
        .placeholder("Search brands, topics, or hooks", t.muted_foreground)
        .label("Search UGC posts")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.input)
        .on_submit(|s: &mut App, _| s.search_ugc_catalog());
    let mut filters = row().w_full().gap(6.0).flex_wrap();
    if let Some(brand) = &query.brand {
        filters = filters.child(button(t, "ugc-clear-brand", &format!("{brand} ×"), Variant::Outline).on_press(|s: &mut App| {
            s.ugc_catalog.query.brand = None; s.search_ugc_catalog();
        }));
    }
    for platform in [
        CatalogPlatform::All,
        CatalogPlatform::TikTok,
        CatalogPlatform::Instagram,
    ] {
        filters = filters.child(
            filter(
                t,
                &format!("ugc-platform-{}", platform.title()),
                platform.title(),
                query.platform == platform,
            )
            .on_press(move |s: &mut App| {
                s.ugc_catalog.query.platform = platform;
                s.search_ugc_catalog();
            }),
        );
    }
    filters = filters
        .child(
            filter(t, "ugc-carousels", "Carousels", query.carousels).on_press(|s: &mut App| {
                s.ugc_catalog.query.carousels = !s.ugc_catalog.query.carousels;
                s.search_ugc_catalog();
            }),
        )
        .child(
            filter(t, "ugc-most-viewed", "Most viewed", query.most_viewed).on_press(
                |s: &mut App| {
                    s.ugc_catalog.query.most_viewed = !s.ugc_catalog.query.most_viewed;
                    s.search_ugc_catalog();
                },
            ),
        );
    let body = match &view.page {
        Load::Ready(page) => catalog_results(s, t, page),
        Load::Failed(_) => failure(
            t,
            "ugc-library-unavailable",
            "The UGC Formats library is unavailable.",
            App::load_ugc_catalog,
        ),
        _ => skeleton(t, 3),
    };
    col()
        .key("ugc-catalog")
        .w_full()
        .gap(16.0)
        .child(page_header(
            t,
            "Explore creator posts",
            "TikTok and Instagram examples from UGC Formats.",
        ))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    row()
                        .h(32.0)
                        .grow(1.0)
                        .min_w(0.0)
                        .px(10.0)
                        .center_y()
                        .radius(6.0)
                        .border(1.0, t.border)
                        .child(input),
                )
                .child(
                    button(t, "ugc-catalog-search", "Search", Variant::Primary)
                        .on_press(App::search_ugc_catalog),
                ),
        )
        .child(filters)
        .child(body)
}

fn filter(t: &Theme, key: &str, title: &str, active: bool) -> El {
    button(
        t,
        key,
        title,
        if active {
            Variant::Outline
        } else {
            Variant::Ghost
        },
    )
    .checked(active)
}

fn catalog_results(s: &App, t: &Theme, page: &CatalogPage) -> El {
    let mut result = col().w_full().gap(12.0);
    let mut pager = row().gap(6.0);
    if !s.ugc_catalog.previous.is_empty() {
        pager = pager.child(
            button(t, "ugc-catalog-prev", "Previous", Variant::Outline)
                .on_press(|s: &mut App| s.step_ugc_catalog(false)),
        );
    }
    if page.next_offset.is_some() {
        pager = pager.child(
            button(t, "ugc-catalog-next", "Next page", Variant::Outline)
                .on_press(|s: &mut App| s.step_ugc_catalog(true)),
        );
    }
    result = result.child(
        row()
            .w_full()
            .gap(8.0)
            .flex_wrap()
            .justify_between()
            .center_y()
            .child(label(
                if page.posts.is_empty() {
                    "No posts on this page. Try another search or filter.".into()
                } else {
                    format!(
                        "Posts {}–{} · {} matches",
                        page.offset + 1,
                        page.offset + page.posts.len(),
                        page.count
                    )
                },
                type_::SM,
                t.muted_foreground,
            ))
            .child(pager),
    );
    let mut cards = row().w_full().gap(12.0).flex_wrap();
    for post in &page.posts {
        cards = cards.child(catalog_card(s, t, post));
    }
    if page.next_offset.is_none() && page.offset + page.posts.len() < page.count {
        result = result.child(
            row()
                .w_full()
                .gap(8.0)
                .flex_wrap()
                .center_y()
                .child(label(
                    "UGC Formats requires sign-in for more results.",
                    type_::SM,
                    t.muted_foreground,
                ))
                .child(
                    button(t, "ugc-full-library", "Open full library", Variant::Outline)
                        .on_press_tx(|s: &mut App, tx| {
                            s.open_source("https://www.ugcformats.com/", tx)
                        }),
                ),
        );
    }
    result.child(cards)
}

fn catalog_card(s: &App, t: &Theme, post: &CatalogPost) -> El {
    let name = post.brand.as_deref().unwrap_or("Creator post");
    let line = post
        .opening_line
        .as_deref()
        .or(post.title.as_deref())
        .unwrap_or("Open the source post for details.");
    let line: String = line.chars().take(155).collect();
    let slug = post.slug.clone();
    let selected = post.clone();
    let tag = [
        post.platform.as_deref(),
        post.hook.as_deref(),
        post.style.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ");
    let mut metrics = Vec::new();
    if let Some(creator) = &post.creator {
        metrics.push(format!("@{creator}"));
    }
    if let Some(views) = post.views {
        metrics.push(format!("{views:.0} views"));
    }
    if let Some(date) = &post.published_at {
        metrics.push(crate::format::date(date));
    }
    let mut actions = row().gap(4.0).flex_wrap()
        .child(button(t, &format!("ugc-open-{slug}"), "Post details", Variant::Outline)
            .on_press(move |s: &mut App| s.open_ugc_post(selected.clone())))
        .child(button(t, &format!("ugc-ask-{slug}"), "Ask agent", Variant::Ghost)
            .on_press(move |s: &mut App| {
                s.ask_agent(&format!("Read UGC Formats post {slug} with ugc.catalog_post. Explain the opening hook, give two original ways to adapt it for this business, and cite the source."));
            }));
    if let Some(original) = post.source_url.clone() {
        actions = actions.child(
            button(
                t,
                &format!("ugc-original-{}", post.slug),
                "Open original",
                Variant::Ghost,
            )
            .on_press_tx(move |s: &mut App, tx| s.open_source(&original, tx)),
        );
    }
    let cover = s
        .ugc_catalog
        .covers
        .get(&post.slug)
        .and_then(|cover| cover.as_ref())
        .and_then(|cover| cover.pixels());
    let mut preview = col()
        .key(format!("ugc-cover-{}", post.slug))
        .w_full()
        .h(300.0)
        .radius(8.0)
        .clip_rounded(8.0)
        .fill(t.accent);
    if let Some(pixels) = cover {
        preview = preview.pixels_fit(pixels, rune::SurfaceFit::Fill);
    } else {
        preview = preview.center().padding(12.0).child(
            label(
                if post.cover_url.is_none() {
                    &line
                } else if s.ugc_catalog.covers.contains_key(&post.slug) {
                    "Loading preview…"
                } else {
                    "Preview unavailable"
                },
                type_::SM,
                t.muted_foreground,
            )
            .wrap(),
        );
    }
    let selected = post.clone();
    preview = preview
        .role("button")
        .label("Play post")
        .focusable(true)
        .cursor(rune::Cursor::Pointer)
        .on_press(move |s: &mut App| s.open_ugc_post(selected.clone()))
        .child(
            row().w_full().grow(1.0).items_end().padding(8.0).child(
                label(
                    if post.video_url.is_some() {
                        "▶ Play video"
                    } else {
                        "Open carousel"
                    },
                    type_::XS_MEDIUM,
                    rune::Color::WHITE,
                )
                .padding(6.0)
                .radius(5.0)
                .fill(rune::Color::BLACK.alpha(0.7)),
            ),
        );
    col()
        .key(format!("ugc-card-{}", post.slug))
        .w(214.0)
        .max_w(214.0)
        .gap(8.0)
        .child(preview)
        .child(label(name, type_::SM_MEDIUM, t.foreground).wrap())
        .child(label(metrics.join(" · "), type_::XS, t.muted_foreground).wrap())
        .child(label(tag, type_::XS, t.muted_foreground).wrap())
        .child(actions)
}

fn info_panel(t: &Theme, title: &str, body: &str) -> El {
    col().w_full().gap(8.0).padding(16.0).radius(10.0).fill(t.accent)
        .child(label(title, type_::SM_MEDIUM, t.foreground))
        .child(label(body, type_::SM, t.muted_foreground).wrap())
}

fn post_detail(s: &App, t: &Theme, post: &CatalogPost) -> El {
    let slug = post.slug.clone();
    let original = post.source_url.clone().unwrap_or_else(|| post.url.clone());
    let header = row().w_full().gap(12.0).center_y().flex_wrap()
        .child(button(t, "ugc-detail-back", "← Back to library", Variant::Outline).on_press(App::close_ugc_post))
        .child(label(post.brand.as_deref().unwrap_or("Creator post"), type_::SM_MEDIUM, t.foreground))
        .child(button(t, "ugc-detail-ask", "Ask agent to adapt this", Variant::Primary).on_press(move |s: &mut App| {
            s.ask_agent(&format!("Read UGC Formats post {slug} using ugc.catalog_post, including its transcript, caption and performance. Draft an original creator brief for this business with source attribution, shot list, hook and a measurable test. Separate inspiration from evidence of sales."));
        }))
        .child(button(t, "ugc-detail-original", "Open original", Variant::Ghost).on_press_tx(move |s: &mut App, tx| s.open_source(&original, tx)));
    let mut player = col().w(270.0).h(480.0).radius(10.0);
    if post.video_url.is_some() {
        player = player.key("ugc-video").label("UGC video player");
    } else if let Some(pixels) = s.ugc_catalog.covers.get(&post.slug).and_then(|x| x.as_ref()).and_then(|x| x.pixels()) {
        player = player.pixels_fit(pixels, rune::SurfaceFit::Fill);
    } else { player = player.fill(t.accent).child(label("Video not supplied for this post", type_::SM, t.muted_foreground).wrap()); }
    let metric = |v: Option<f64>| v.map(|n| format!("{n:.0}")).unwrap_or_else(|| "Unavailable".into());
    let performance = format!("{} views   ·   {} likes   ·   {} comments\n{} saves   ·   {} shares", metric(post.views), metric(post.likes), metric(post.comments), metric(post.saves), metric(post.shares));
    let creator = format!("@{} · {}\n{} followers · {}\nPosted {}", post.creator.as_deref().unwrap_or("Unknown"), post.platform.as_deref().unwrap_or("Unknown platform"), metric(post.followers), post.region.as_deref().unwrap_or("Region unavailable"), post.published_at.as_deref().unwrap_or("Date unavailable"));
    let mut transcript = post.opening_line.clone().unwrap_or_else(|| "Opening hook unavailable".into());
    if post.transcript.is_empty() {
        transcript.push_str("\n\nNo speech transcript supplied. The hook may be on-screen text or taken from the caption.");
    } else {
        transcript.push_str("\n\n");
        transcript.push_str(&post.transcript.iter().map(|line| format!("{:02}:{:02}  {}", line.t as u64 / 60, line.t as u64 % 60, line.text)).collect::<Vec<_>>().join("\n"));
    }
    let mut detail = col().grow(1.0).min_w(280.0).gap(12.0)
        .child(label([post.hook.as_deref(), post.style.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(" · "), type_::SM, t.muted_foreground))
        .child(info_panel(t, "Performance", &performance))
        .child(row().w_full().gap(12.0).items_start()
            .child(col().grow(1.0).min_w(180.0).max_h(280.0).scroll(rune::ScrollSpec { stick_bottom: false }).child(info_panel(t, "Hook & transcript", &transcript)))
            .child(col().grow(1.0).min_w(180.0).gap(12.0)
                .child(info_panel(t, "Caption", post.caption.as_deref().unwrap_or("Caption not supplied")))
                .child(info_panel(t, "Creator", &creator))));
    match &s.ugc_catalog.detail {
        Load::Loading => detail = detail.child(label("Loading full post details…", type_::SM, t.muted_foreground)),
        Load::Failed(_) => { let post = post.clone(); detail = detail.child(button(t, "ugc-detail-retry", "Retry post details", Variant::Outline).on_press(move |s: &mut App| s.open_ugc_post(post.clone()))); }
        _ => {}
    }
    let mut page = col().w_full().gap(20.0).child(header)
        .child(row().w_full().gap(24.0).items_start().flex_wrap().child(player).child(detail))
        .child(label("Source: UGC Formats · Provider-reported metrics; views and engagement do not establish sales or ROI.", type_::XS, t.muted_foreground).wrap());
    if let Load::Ready(data) = &s.ugc_catalog.detail {
        if !data.related.is_empty() {
            let mut related = row().gap(12.0).flex_wrap();
            for post in data.related.iter().take(6) { related = related.child(catalog_card(s, t, post)); }
            page = page.child(label("More with this hook", type_::SM_MEDIUM, t.foreground)).child(related);
        }
    }
    page
}

fn brands_view(s: &App, t: &Theme) -> El {
    let input = field_input(&s.ugc_catalog.input, type_::SM, t).key("ugc-brand-search").w_full()
        .placeholder("Search brands or industries", t.muted_foreground).label("Search UGC brands")
        .on_edit(|s: &mut App| &mut s.ugc_catalog.input).on_submit(|s: &mut App, _| s.load_ugc_brands());
    let mut page = col().w_full().gap(16.0).child(page_header(t, "Brands", "Find brand examples and compare the formats used in their creator posts.")).child(row().w_full().gap(8.0).child(input).child(button(t, "ugc-brand-search-submit", "Search", Variant::Primary).on_press(App::load_ugc_brands)));
    match &s.ugc_catalog.brands {
        Load::Ready(data) => {
            page = page.child(label(format!("{} brands · UGC Formats catalog aggregates", data.count), type_::SM, t.muted_foreground));
            let mut cards = row().w_full().gap(12.0).flex_wrap();
            if data.brands.len() < data.count { page = page.child(label(format!("Showing {} accessible brands. Search by name to find more; the provider limits public results.", data.brands.len()), type_::SM, t.muted_foreground).wrap()); }
            for brand in &data.brands {
                let name = brand.name.clone(); let ask = name.clone();
                let num = |v: Option<f64>| v.map(|n| format!("{n:.0}")).unwrap_or_else(|| "—".into());
                cards = cards.child(col().key(format!("ugc-brand-{}", brand.slug)).w(280.0).padding(16.0).gap(10.0).radius(10.0).fill(t.accent)
                    .child(label(&brand.name, type_::SM_MEDIUM, t.foreground).wrap())
                    .child(label(format!("{} · {}", brand.category.as_deref().unwrap_or(""), brand.kind.as_deref().unwrap_or("")), type_::XS, t.muted_foreground))
                    .child(label(brand.about.as_deref().unwrap_or(""), type_::SM, t.muted_foreground).wrap())
                    .child(label(format!("{} views · {} posts\n{} median views · {} creators", num(brand.views), num(brand.posts), num(brand.median_views), num(brand.creators)), type_::SM, t.foreground).wrap())
                    .child(label(format!("Data as of {}", brand.data_as_of.as_deref().unwrap_or("unspecified")), type_::XS, t.muted_foreground))
                    .child(row().gap(6.0).child(button(t, &format!("ugc-brand-posts-{}", brand.slug), "View posts", Variant::Outline).on_press(move |s: &mut App| {
                        s.ugc_catalog.query = crate::ugc::CatalogQuery { brand: Some(name.clone()), ..Default::default() };
                        s.ugc_catalog.input.text.clear(); s.ugc_catalog.previous.clear(); s.ugc_catalog.saved = false; s.ugc_catalog.brands_tab = false; s.load_ugc_catalog();
                    })).child(button(t, &format!("ugc-brand-ask-{}", brand.slug), "Ask agent", Variant::Ghost).on_press(move |s: &mut App| {
                        s.ask_agent(&format!("Use ugc.catalog_brands with q {ask:?}, then ugc.catalog_search with category {ask:?}. Compare its hooks, styles and performance, cite sources and propose an original UGC test for this business."));
                    }))));
            }
            page.child(cards)
        }
        Load::Failed(_) => page.child(failure(t, "ugc-brands-failed", "The brand directory is unavailable.", App::load_ugc_brands)),
        _ => page.child(skeleton(t, 3)),
    }
}
