//! Settings (`components/settings-dialog.tsx`, `harness-settings.tsx`,
//! `business-memory-settings.tsx`): a large dialog with the sections on the
//! left and the chosen one on a panel on the right.

use rune::{Align, Color, Cursor, El, ScrollSpec, Side, col, el, row, text_input};
use rune_kit::Kit;

use crate::brands;
use crate::icons;
use crate::net::ProviderChange;
use crate::prefs::{ChatWidth, Landing, Style, ThemePref};
use crate::settings::{Bridge, Catalog, Instance, NOTE_KINDS, kind_label};
use crate::state::{App, Load, Menu, Page, SettingsPage};
use crate::ui::widgets::track_hover;
use crate::theme::{Theme, shadows, type_};
use crate::ui::widgets::{CONTROL, Variant, account_tile, button, ico, label};

/// The scrim and the dialog, as two layers over the window.
pub fn view(s: &App, t: &Theme, k: &Kit, page: SettingsPage) -> Vec<El> {
    let settings_groups: [(&str, &[SettingsPage]); 2] = [
        ("Preferences", &[SettingsPage::General, SettingsPage::Agent, SettingsPage::Integrations, SettingsPage::Tasks, SettingsPage::Shortcuts, SettingsPage::Chats]),
        ("Account", &[SettingsPage::Account, SettingsPage::Privacy, SettingsPage::Diagnostics, SettingsPage::About]),
    ];
    let workspace: [(&str, Page, &'static rune::Icon); 3] = [
        ("Usage", Page::Usage, &icons::GAUGE),
        ("Businesses", Page::Businesses, &icons::BUILDING),
        ("Clients and products", Page::Clients, &icons::BRIEFCASE),
    ];

    let mut scroll = col().w_full().gap(20.0);
    for (group, pages) in settings_groups {
        let mut g = col().w_full().gap(2.0).child(label(group, type_::XS_MEDIUM, t.muted_foreground).px(8.0).pb(4.0));
        for p in pages {
            let p = *p;
            let on = p == page;
            let mut item = row()
                .key(format!("settings-nav-{}", p.key()))
                .w_full()
                .h(32.0)
                .px(8.0)
                .gap(10.0)
                .center_y()
                .radius(6.0)
                .role("link")
                .label(p.title())
                .checked(on)
                .focusable(true)
                .cursor(Cursor::Pointer)
                .hover(t.sidebar_accent)
                .motion(CONTROL)
                .on_press(move |s: &mut App| s.show_settings(p))
                .child(ico(page_icon(p), 14.0, if on { t.primary_ink } else { t.muted_foreground }))
                .child(label(p.title(), type_::SM, if on { t.foreground } else { t.sidebar_foreground }));
            if on {
                item = item.fill(t.sidebar_accent);
            }
            g = g.child(item);
        }
        scroll = scroll.child(g);
    }
    let mut workspace_group =
        col().w_full().gap(2.0).child(label("Workspace", type_::XS_MEDIUM, t.muted_foreground).px(8.0).pb(4.0));
    for (title, p, icon) in workspace {
        let hk = format!("settings-nav-{}", p.key());
        let hovered = s.row_hover.as_deref() == Some(hk.as_str());
        let item = row()
            .key(hk.clone())
            .w_full()
            .h(32.0)
            .px(8.0)
            .gap(10.0)
            .center_y()
            .radius(6.0)
            .role("link")
            .label(title)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .hover(t.sidebar_accent)
            .motion(CONTROL)
            .on_hover_change(track_hover(hk))
            .on_press(move |s: &mut App| {
                s.close_settings();
                s.show_page(p);
            })
            .child(ico(icon, 14.0, if hovered { t.primary_ink } else { t.muted_foreground }))
            .child(label(title, type_::SM, if hovered { t.foreground } else { t.sidebar_foreground }));
        workspace_group = workspace_group.child(if hovered { item.fill(t.sidebar_accent) } else { item });
    }
    scroll = scroll.child(workspace_group);

    let out_hovered = s.row_hover.as_deref() == Some("settings:sign-out");
    let out_ink = if out_hovered { t.wrong } else { t.muted_foreground };
    let sign_out = row()
        .key("settings-sign-out-nav")
        .w_full()
        .h(36.0)
        .px(8.0)
        .gap(10.0)
        .center_y()
        .radius(6.0)
        .role("button")
        .label("Sign out")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .on_hover_change(track_hover("settings:sign-out".into()))
        .fill(if out_hovered { t.wrong_soft } else { t.wrong_soft.alpha(0.0) })
        .motion(CONTROL)
        .on_press(|s: &mut App| {
            s.close_settings();
            s.sign_out();
        })
        .child(ico(&icons::LOG_OUT, 14.0, out_ink))
        .child(label("Sign out", type_::SM, if out_hovered { t.wrong } else { t.foreground }).truncate());

    let nav = col()
        .key("settings-nav")
        .w(248.0)
        .h_full()
        .min_h(0.0)
        .px(8.0)
        .pt(12.0)
        .pb(8.0)
        .gap(12.0)
        .child(label("Settings", type_::BASE_MEDIUM, t.foreground).px(8.0).pb(4.0))
        .child(text_input(&s.settings_query, type_::SM_13)
            .key("settings-search").w_full().h(36.0).px(8.0).radius(6.0)
            .fill(t.control).color(t.foreground).label("Search settings pages")
            .placeholder("Search settings…",t.muted_foreground)
            .on_edit(|s: &mut App| &mut s.settings_query)
            .on_submit(|s: &mut App,_tx| {
                if let Some(page)=crate::settings::matching_pages(&s.settings_query.text).first().copied() {s.show_settings(page);}
                else if let Some((page,_))=crate::settings::matching_workspace_pages(&s.settings_query.text).first().copied() {s.close_settings();s.show_page(page);}
            }))
        .child(
            col()
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .child(scroll.scroll(ScrollSpec { stick_bottom: false })),
        )
        .child(el().w_full().h(1.0).fill(t.border))
        .child(update_row(s, t))
        .child(sign_out);

    let searching = !s.settings_query.text.trim().is_empty();
    let body = if searching { search_results(s,t) } else { match page {
        SettingsPage::General => general(s, t),
        SettingsPage::Agent => agent(s, t, k),
        SettingsPage::Integrations => integrations(s,t),
        SettingsPage::Shortcuts => shortcuts(s,t),
        SettingsPage::Tasks => tasks(s,t),
        SettingsPage::Account => account(s, t),
        SettingsPage::Privacy => privacy(t),
        SettingsPage::About => about(t),
        SettingsPage::Diagnostics => diagnostics(s,t),
        SettingsPage::Chats => chat_settings(s,t),
    }};
    let close = row()
        .key("settings-close")
        .size(28.0, 28.0)
        .radius(6.0)
        .center()
        .role("button")
        .label("Close settings")
        .help("Close")
        .cursor(Cursor::Pointer)
        .hover(t.hover_tint)
        .on_press(|s: &mut App| s.close_settings())
        .child(ico(&icons::X, 16.0, t.muted_foreground));
    let header = row()
        .w_full()
        .px(24.0)
        .py(16.0)
        .gap(16.0)
        .items_start()
        .child(col().grow(1.0).min_w(0.0).gap(2.0).child(label(if searching {"Search settings"} else {page.title()}, type_::TITLE.lh(24.0), t.foreground).role("heading")).child(label(if searching {"Find a settings page by its name or controls."} else {page.description()}, type_::SM_13, t.muted_foreground)))
        .child(close);
    let mut content = col().w_full().max_w(720.0).gap(20.0);
    if let Some(e) = &s.settings_error {
        content = content.child(
            row()
                .key("settings-error")
                .w_full()
                .px(14.0)
                .py(10.0)
                .radius(10.0)
                .fill(t.wrong_soft)
                .live_region(rune::LiveRegion::Polite)
                .child(label(e.clone(), type_::SM_13, t.wrong).wrap().grow(1.0).min_w(0.0))
                .child(label("Dismiss", type_::XS_MEDIUM, t.muted_foreground).key("settings-error-dismiss").role("button").cursor(Cursor::Pointer).on_press(|s: &mut App| s.settings_error = None)),
        );
    }
    content = content.child(body);
    let panel = shadows(
        col()
            .key(format!("settings-{}", page.key()))
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .radius(10.0)
            .fill(t.background)
            .clip_rounded(10.0)
            .child(header)
            .child(
                col()
                    .key("settings-scroll")
                    .w_full()
                    .grow(1.0)
                    .min_h(0.0)
                    .child(col().w_full().items_center().px(32.0).pt(8.0).pb(32.0).child(content))
                    .scroll(ScrollSpec { stick_bottom: false }),
            ),
        &t.panel_shadow,
    );
    let dialog = shadows(
        row()
            .key("settings-dialog")
            .role("dialog")
            .label("Settings")
            .w_full()
            .min_w(1120.0)
            .max_w(1360.0)
            .h_full()
            .min_h(840.0)
            .max_h(1020.0)
            .padding(8.0)
            .radius(16.0)
            .fill(t.sidebar)
            .border(1.0, t.border)
            .child(nav)
            .child(panel),
        &t.float_shadow,
    )
    .modal(true, |s: &mut App| s.close_settings());
    vec![
        el().key("settings-scrim").absolute(0.0, 0.0).w_full().h_full().fill(Color::BLACK.alpha(0.25)).a11y_hidden(),
        el().key("settings-layer").absolute(0.0, 0.0).w_full().h_full().padding(16.0).center().child(dialog),
    ]
}

fn chat_settings(s: &App, t: &Theme) -> El {
    let org = &s.chat_organization;
    let busy = org.mutation.is_some() || org.request.is_some() || !org.loaded;
    let mut views = col()
        .w_full().min_w(0.0).items_start()
        .gap(12.0)
        .children(
            org.error
                .as_ref()
                .map(|error| label(error, type_::SM_13, t.wrong).wrap().w_full().min_w(0.0)),
        )
        .child(
            row().w_full().child(
                button(
                    t,
                    "refresh-chat-views",
                    if org.request.is_some() {
                        "Loading views…"
                    } else {
                        "Refresh views"
                    },
                    Variant::Ghost,
                )
                .disabled(org.request.is_some())
                .on_press(|s: &mut App| s.refresh_chat_workspace()),
            ),
        )
        .child(
            label(
                format!(
                    "Current view: {} · {}",
                    org.status.title(),
                    s.chat_filter
                        .as_ref()
                        .and_then(|id| s.businesses.iter().find(|b| &b.id == id))
                        .map(|b| b.name.as_str())
                        .unwrap_or("All businesses")
                ),
                type_::SM_13,
                t.muted_foreground,
            )
            .wrap().w_full().min_w(0.0),
        )
        .child(
            text_input(&org.view_name, type_::SM_13)
                .key("saved-view-name")
                .w_full()
                .h(36.0)
                .px(12.0).radius(8.0).fill(t.control).border(1.0,t.border).color(t.foreground)
                .label("Saved view name")
                .placeholder("Name this view", t.muted_foreground)
                .on_edit(|s: &mut App| &mut s.chat_organization.view_name),
        )
        .child(
            row().w_full().child(
                button(t, "chat-save-view", "Save current view", Variant::Outline)
                    .disabled(busy)
                    .on_press(|s: &mut App| s.save_chat_view()),
            ),
        );
    for view in &org.preferences.views {
        let view = view.clone();
        let id = view.id.clone();
        let revision = org.preferences.revision;
        views=views.child(row().w_full().gap(8.0).center_y()
            .child(col().grow(1.0).min_w(0.0).gap(3.0).child(label(view.name.clone(),type_::SM_13,t.foreground).wrap().w_full().min_w(0.0)).child(label(format!("{} · {}",view.status.title(),view.business_id.as_ref().and_then(|id|s.businesses.iter().find(|b|&b.id==id)).map(|b|b.name.as_str()).unwrap_or(if view.business_id.is_some(){"Business unavailable"}else{"All businesses"})),type_::XS,t.muted_foreground).wrap().w_full().min_w(0.0)))
            .child(button(t,&format!("chat-view-open-{id}"),"Open",Variant::Outline).disabled(busy).on_press(move|s:&mut App|{s.close_settings();s.choose_chat_list(view.status,view.business_id.clone());}))
            .child(button(t,&format!("chat-view-delete-{id}"),"Delete view",Variant::Ghost).disabled(busy).on_press(move|s:&mut App|s.send_chat_organization(serde_json::json!({"kind":"DELETE_VIEW","id":id,"expectedRevision":revision}),false))));
    }
    col().w_full().min_w(0.0).items_start().gap(20.0)
        .child(views)
        .child(label("Snooze durations in minutes (one to four, separated by commas). Snoozing hides a chat without stopping its agent work.",type_::SM_13,t.muted_foreground).wrap().w_full().min_w(0.0))
        .child(text_input(&org.presets,type_::SM_13).key("snooze-presets").w_full().h(36.0).px(12.0).radius(8.0).fill(t.control).border(1.0,t.border).color(t.foreground).label("Snooze durations in minutes").on_edit(|s:&mut App|&mut s.chat_organization.presets))
        .child(row().w_full().child(button(t,"save-snooze-presets","Save snooze durations",Variant::Outline).disabled(busy).on_press(|s:&mut App|s.save_snooze_presets())))
        .child(label("Drag chats within their business folder to change the order. Order and views are saved privately for your sign-in across devices.",type_::SM_13,t.muted_foreground).wrap().w_full().min_w(0.0))
        .child(row().w_full().child(button(t,"reset-chat-order","Sort by recent activity",Variant::Outline).disabled(busy).on_press(|s:&mut App|s.send_chat_organization(serde_json::json!({"kind":"RESET_ORDER","expectedRevision":s.chat_organization.preferences.revision}),false))))
}

fn diagnostics(s: &App, t: &Theme) -> El {
    let busy = matches!(s.system_status, Load::Loading);
    let mut content = col().w_full().gap(16.0).child(
        row().child(
            button(
                t,
                "diagnostics-refresh",
                if busy {
                    "Checking…"
                } else {
                    "Refresh status"
                },
                Variant::Outline,
            )
            .disabled(busy)
            .on_press(|s: &mut App| s.refresh_system_status()),
        ),
    );
    match &s.system_status {
        Load::Ready(status)=> {
            let heartbeat=|online|if online {"Recent heartbeat"}else{"No recent heartbeat"};
            content=content.child(group(t,"diagnostics-services","Services",Some("Heartbeats show that a service was recently reachable. They do not verify a model connection or prove a browser action succeeded."),vec![
                setting(t,"Database",Some(if status.database=="CONNECTED" {"Connected".into()}else{"Unknown".into()}),None),
                setting(t,"Agent worker",Some(heartbeat(status.agent_worker_online).into()),None),
                setting(t,"Agent browser host",Some(heartbeat(status.browser_host_online).into()),None),
                setting(t,"Server version",Some(status.version.clone().unwrap_or_else(||"Unknown".into())),None),
            ]))
            .child(group(t,"diagnostics-work","Your work",Some("Recorded queue states for your sign-in. Counts do not include other members. Refresh to check for changes."),vec![
                setting(t,"Agent requests",Some(format!("{} queued · {} marked running",status.requests.queued,status.requests.running)),None),
                setting(t,"Interrupted requests",Some(format!("{} in the last 24 hours. Review the chat before continuing; uncertain work is not automatically repeated.",status.requests.interrupted_last_day)),None),
                setting(t,"Browser commands",Some(format!("{} queued · {} marked running",status.browser_commands.queued,status.browser_commands.running)),None),
            ]))
            .child(label(format!("Checked at {}",status.checked_at),type_::XS,t.muted_foreground).wrap());
        }
        Load::Failed(_)=>content=content.child(label("Could not read service status. Check the server connection and try again. No work was restarted.",type_::SM_13,t.wrong).wrap()),
        _=>content=content.child(label("Checking service status…",type_::SM_13,t.muted_foreground)),
    }
    content.child(
        row().child(
            button(
                t,
                "diagnostics-connections",
                "Check model connections",
                Variant::Ghost,
            )
            .on_press(|s: &mut App| s.show_settings(SettingsPage::Agent)),
        ),
    )
}

fn search_results(s: &App, t: &Theme) -> El {
    let pages = crate::settings::matching_pages(&s.settings_query.text);
    let workspace = crate::settings::matching_workspace_pages(&s.settings_query.text);
    let count = pages.len() + workspace.len();
    let mut results = col()
        .w_full()
        .gap(16.0)
        .key("settings-search-results")
        .child(
            label(
                format!("{count} matching {}", if count == 1 { "page" } else { "pages" }),
                type_::SM_13,
                t.muted_foreground,
            )
            .live_region(rune::LiveRegion::Polite),
        );
    for page in pages {
        results = results.child(
            col()
                .w_full()
                .gap(4.0)
                .child(
                    row().child(
                        button(
                            t,
                            &format!("settings-search-{}", page.key()),
                            &format!("Open {}", page.title()),
                            Variant::Outline,
                        )
                        .on_press(move |s: &mut App| s.show_settings(page)),
                    ),
                )
                .child(label(page.description(), type_::SM_13, t.muted_foreground).wrap()),
        );
    }
    for (page, title) in workspace {
        results = results.child(
            row().child(
                button(
                    t,
                    &format!("settings-search-workspace-{}", page.key()),
                    &format!("Open {title}"),
                    Variant::Outline,
                )
                .on_press(move |s: &mut App| {
                    s.close_settings();
                    s.show_page(page);
                }),
            ),
        );
    }
    if count == 0 {
        results=results.child(label("No settings pages match. Try a control name such as model, notification, Jira or shortcut.",type_::SM_13,t.muted_foreground).wrap());
    }
    results.child(
        row().child(
            button(t, "settings-search-clear", "Clear search", Variant::Ghost)
                .on_press(|s: &mut App| s.settings_query = rune::TextEdit::new("")),
        ),
    )
}

fn page_icon(p: SettingsPage) -> &'static rune::Icon {
    match p {
        SettingsPage::General => &icons::SLIDERS_HORIZONTAL,
        SettingsPage::Agent => &icons::MESSAGES_SQUARE,
        SettingsPage::Integrations => &icons::LINK,
        SettingsPage::Shortcuts => &icons::KEYBOARD,
        SettingsPage::Tasks => &icons::CALENDAR_CLOCK,
        SettingsPage::Account => &icons::USER_ROUND,
        SettingsPage::Privacy => &icons::SHIELD,
        SettingsPage::About => &icons::INFO,
        SettingsPage::Diagnostics => &icons::WRENCH,
        SettingsPage::Chats => &icons::MESSAGES_SQUARE,
    }
}

// ---- Parts ------------------------------------------------------------------

/// A titled card of rows, as Rune's settings draw one: a small muted title
/// above a hairline-bordered card whose rows are split by inset rules.
fn group(t: &Theme, key: &str, title: &str, description: Option<&str>, rows: Vec<El>) -> El {
    let mut head = col().w_full().gap(2.0).px(12.0).child(label(title.to_string(), type_::SM_MEDIUM.lh(18.0), t.muted_foreground).role("heading"));
    if let Some(d) = description {
        head = head.child(label(d.to_string(), type_::XS.lh(16.0), t.muted_foreground.alpha(0.8)).wrap());
    }
    let mut card = col().w_full().padding(4.0).radius(12.0).fill(t.card).border(1.0, t.foreground.alpha(0.07));
    for (i, r) in rows.into_iter().enumerate() {
        if i > 0 {
            card = card.child(el().h(1.0).mx(12.0).fill(t.foreground.alpha(0.07)).a11y_hidden());
        }
        card = card.child(r);
    }
    col().key(key.to_string()).w_full().gap(8.0).child(head).child(shadows(card, &t.card_shadow))
}

/// A row: its name (and a short note under it) on the left, its control on the right.
fn setting(t: &Theme, name: &str, description: Option<String>, control: Option<El>) -> El {
    let mut left = col()
        .min_w(0.0)
        .max_w(420.0)
        .gap(2.0)
        .shrink()
        .child(label(name.to_string(), type_::SM, t.foreground));
    let tall = description.is_some();
    if let Some(d) = description {
        left = left.child(label(d, type_::XS.lh(16.0), t.muted_foreground).wrap());
    }
    let mut r = row()
        .w_full()
        .min_h(if tall { 56.0 } else { 44.0 })
        .px(12.0)
        .py(8.0)
        .gap(16.0)
        .center_y()
        .radius(8.0)
        .child(left)
        .child(el().grow(1.0).min_w(8.0).shrink());
    if let Some(c) = control {
        r = r.child(c.shrink());
    }
    r
}

/// An on/off switch, as Rune draws one: a 38 by 22 track and a white knob with a soft shadow.
fn switch(t: &Theme, key: &str, name: &str, on: bool, act: impl Fn(&mut App) + 'static) -> El {
    let (w, h, k) = (38.0, 22.0, 18.0);
    let inset = (h - k) / 2.0;
    el()
        .key(key.to_string())
        .size(w, h)
        .radius(h / 2.0)
        .role("switch")
        .label(name.to_string())
        .checked(on)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .motion(CONTROL)
        .fill(if on { t.primary_ink } else { t.muted_foreground.alpha(0.3) })
        .on_press(move |s: &mut App| act(s))
        .child(
            el().key(format!("{key}-knob"))
                .size(k, k)
                .absolute(if on { w - k - inset } else { inset }, inset)
                .radius(k / 2.0)
                .fill(Color::WHITE)
                .shadow(1.0, 3.0, Color::BLACK.alpha(0.25))
                .motion(CONTROL),
        )
}

/// A choice between a few options, in the tab style.
fn choice<T: Copy + PartialEq + 'static>(t: &Theme, key: &str, value: T, options: &[(T, &str)], act: impl Fn(&mut App, T) + Clone + 'static) -> El {
    let mut r = row().key(key.to_string()).h(28.0).padding(2.0).gap(0.0).radius(8.0).fill(t.accent).role("radiogroup");
    for (i, (v, name)) in options.iter().enumerate() {
        let on = *v == value;
        let (v, act) = (*v, act.clone());
        let mut chip = row()
            .key(format!("{key}-{i}"))
            .h_full()
            .min_w(64.0)
            .px(12.0)
            .radius(6.0)
            .center()
            .role("radio")
            .label(name.to_string())
            .checked(on)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .motion(CONTROL)
            .on_press(move |s: &mut App| act(s, v))
            .child(label(name.to_string(), type_::XS_MEDIUM, if on { t.foreground } else { t.muted_foreground }));
        if on {
            chip = shadows(chip.fill(t.control), &t.control_shadow);
        }
        r = r.child(chip);
    }
    r
}

fn small_button(t: &Theme, key: &str, name: &str) -> El {
    button(t, key, name, Variant::Outline).h(28.0).px(10.0)
}


fn muted(t: &Theme, s: &str) -> El {
    label(s.to_string(), type_::XS, t.muted_foreground)
}

// ---- General ----------------------------------------------------------------

fn theme_preview(dark: bool) -> El {
    let (bg, side1, side2, panel, line1, line2) = if dark {
        (crate::theme::hex("#27272a"), crate::theme::hex("#52525b"), crate::theme::hex("#3f3f46"), crate::theme::hex("#18181b"), crate::theme::hex("#52525b"), crate::theme::hex("#3f3f46"))
    } else {
        (crate::theme::hex("#f4f4f5"), crate::theme::hex("#d4d4d8"), crate::theme::hex("#e4e4e7"), Color::WHITE, crate::theme::hex("#d4d4d8"), crate::theme::hex("#e4e4e7"))
    };
    row()
        .w_full()
        .h(64.0)
        .padding(4.0)
        .gap(4.0)
        .radius(6.0)
        .fill(bg)
        .child(col().w_frac(0.25).padding(2.0).gap(4.0).child(el().w_full().h(6.0).radius(3.0).fill(side1)).child(el().w_frac(0.66).h(6.0).radius(3.0).fill(side2)))
        .child(col().grow(1.0).padding(6.0).gap(4.0).radius(4.0).fill(panel).child(el().w_frac(0.5).h(6.0).radius(3.0).fill(line1)).child(el().w_frac(0.75).h(6.0).radius(3.0).fill(line2)))
}

fn general(s: &App, t: &Theme) -> El {
    let mut cards = row().w_full().gap(12.0);
    for (pref, name, icon) in [(ThemePref::Light, "Light", &icons::SUN), (ThemePref::Dark, "Dark", &icons::MOON), (ThemePref::System, "System", &icons::MONITOR)] {
        let on = s.prefs.theme == pref;
        let preview = if pref == ThemePref::System {
            row().w_full().radius(6.0).clip_rounded(6.0).child(col().grow(1.0).min_w(0.0).child(theme_preview(false))).child(col().grow(1.0).min_w(0.0).child(theme_preview(true)))
        } else {
            theme_preview(pref == ThemePref::Dark)
        };
        let mut foot = row().w_full().pt(8.0).px(2.0).gap(6.0).center_y().child(ico(icon, 14.0, t.muted_foreground)).child(label(name, type_::XS_MEDIUM, t.foreground)).child(el().grow(1.0));
        if on {
            foot = foot.child(ico(&icons::CHECK, 16.0, t.primary_ink));
        }
        let mut card = col()
            .key(format!("theme-{name}"))
            .grow(1.0)
            .min_w(0.0)
            .padding(8.0)
            .radius(10.0)
            .fill(if on { t.accent } else { t.control })
            .role("radio")
            .label(name)
            .checked(on)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .motion(CONTROL)
            .on_press(move |s: &mut App| s.set_pref(|p| p.theme = pref))
            .child(preview)
            .child(foot);
        if on {
            card = card.border(1.0, t.primary_ink.alpha(0.6));
        }
        cards = cards.child(shadows(card, &t.control_shadow));
    }
    let appearance = col()
        .key("appearance")
        .w_full()
        .gap(12.0)
        .child(col().gap(4.0).child(label("Appearance", type_::BASE_MEDIUM.lh(20.0), t.foreground).role("heading")).child(label("System follows your Mac and switches automatically.", type_::SM_13, t.muted_foreground)))
        .child(cards)
        .child(shadows(
            col()
                .w_full()
                .radius(10.0)
                .fill(t.card)
                .child(setting(
                    t,
                    "Chat width",
                    Some("How wide messages and the composer can grow on large windows.".into()),
                    Some(choice(t, "chat-width", s.prefs.chat_width, &[(ChatWidth::Comfortable, "Comfortable"), (ChatWidth::Wide, "Wide")], |s, v| s.set_pref(|p| p.chat_width = v))),
                ))
                .child(el().w_full().h(1.0).fill(t.border))
                .child(setting(
                    t,
                    "Reduce motion",
                    Some("Turn off animations and transitions in this app.".into()),
                    Some(switch(t, "pref-motion", "Reduce motion", s.prefs.reduce_motion, |s| s.set_pref(|p| p.reduce_motion = !p.reduce_motion))),
                )),
            &t.card_shadow,
        ));
    col()
        .w_full()
        .gap(20.0)
        .child(appearance)
        .child(home_design(s, t))
        .child(group(t, "language", "Language and region", None, vec![setting(t, "Interface language", Some("More languages will follow.".into()), Some(muted(t, "English")))]))
        .child(group(
            t,
            "navigation",
            "Navigation",
            None,
            vec![
                setting(
                    t,
                    "A business opens on",
                    Some("The view you land on when switching to a business.".into()),
                    Some(choice(t, "landing", s.prefs.landing, &[(Landing::Agent, "Agent"), (Landing::Today, "Overview")], |s, v| s.set_pref(|p| p.landing = v))),
                ),
                setting(
                    t,
                    "Show issue count in sidebar",
                    Some("The number next to AI answers counts answers that are wrong, unclear or not rated yet.".into()),
                    Some(switch(t, "pref-count", "Show issue count in sidebar", s.prefs.show_issue_count, |s| s.set_pref(|p| p.show_issue_count = !p.show_issue_count))),
                ),
            ],
        ))
}

/// Home's backdrop: the built-in scene, a picture of the person's own, or
/// nothing, always as a dither in the current theme's inks.
fn home_design(s: &App, t: &Theme) -> El {
    use crate::backdrop::{self, HomeBackground};
    let custom = backdrop::has_custom();
    let mut options = vec![(HomeBackground::Default, "Default")];
    if custom {
        options.push((HomeBackground::Custom, "Your picture"));
    }
    options.push((HomeBackground::Off, "None"));
    let shown = if s.prefs.home_background == HomeBackground::Custom && !custom { HomeBackground::Default } else { s.prefs.home_background };

    let preview = match backdrop::current(shown, t.dark) {
        Some(px) => el()
            .key("home-design-preview")
            .w_full()
            .aspect_ratio(16.0 / 9.0)
            .radius(8.0)
            .fill(t.background)
            .clip_rounded(8.0)
            .child(el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).pixels_fit(&px, rune::SurfaceFit::Fill).opacity(if t.dark { 0.5 } else { 0.6 })),
        None => row()
            .key("home-design-preview")
            .w_full()
            .h(120.0)
            .radius(8.0)
            .fill(t.background)
            .center()
            .child(muted(t, "Home shows no background.")),
    };

    let mut buttons = row().gap(8.0).child(
        small_button(t, "home-design-choose", if custom { "Replace picture" } else { "Choose picture" })
            .on_press_tx(|s: &mut App, tx| s.choose_home_background(tx)),
    );
    if custom {
        buttons = buttons.child(small_button(t, "home-design-remove", "Remove").on_press(|s: &mut App| {
            backdrop::remove();
            if s.prefs.home_background == HomeBackground::Custom {
                s.set_pref(|p| p.home_background = HomeBackground::Default);
            }
        }));
    }
    let mut rows = vec![
        setting(
            t,
            "Background",
            Some("Shows behind the composer on Home until you send a message.".into()),
            Some(choice(t, "home-background", shown, &options, |s, v| s.set_pref(|p| p.home_background = v))),
        ),
        setting(t, "Your picture", Some("PNG or JPEG. It is turned into a dither that follows Light and Dark.".into()), Some(buttons)),
    ];
    if let Some(e) = backdrop::error().filter(|_| shown == HomeBackground::Custom) {
        rows.push(row().w_full().px(12.0).py(8.0).child(label(e, type_::XS, t.wrong).wrap().grow(1.0).min_w(0.0)));
    }
    rows.push(col().w_full().px(12.0).pt(4.0).pb(12.0).child(preview));
    group(t, "home-design", "Home design", None, rows)
}

// ---- Agent ------------------------------------------------------------------

fn weekly_brief_summary(s: &App) -> String {
    if s.businesses.is_empty() {
        return "No businesses yet".into();
    }
    let loading = s.brief_settings.rows.values().any(|r| matches!(r.load, Load::Loading) || r.saving)
        || s.brief_settings.rows.len() < s.businesses.len();
    if loading {
        return "Loading…".into();
    }
    let on = s
        .businesses
        .iter()
        .filter(|b| s.brief_settings.rows.get(&b.id).is_some_and(|r| r.enabled()))
        .count();
    format!("{on} of {} on", s.businesses.len())
}

fn weekly_brief_menu_item(t: &Theme, name: &str, id: &str, on: bool, busy: bool, detail: &str) -> El {
    let detail = detail.to_string();
    let row_id = id.to_string();
    let toggle_id = row_id.clone();
    let mut sw = switch(t, &format!("weekly-brief-{toggle_id}"), &format!("Weekly brief for {name}"), on, move |s: &mut App| {
        if let Some(r) = s.brief_settings.rows.get(&toggle_id) {
            if r.saving || matches!(r.load, Load::Loading) {
                return;
            }
        }
        s.set_brief_setting(&toggle_id, !on);
    });
    if busy {
        sw = sw.disabled(true).opacity(0.5);
    }
    row()
        .key(format!("weekly-brief-row-{row_id}"))
        .w_full()
        .min_h(44.0)
        .px(12.0)
        .py(8.0)
        .gap(12.0)
        .center_y()
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(label(name.to_string(), type_::SM, t.foreground).truncate())
                .child(label(detail, type_::XS, t.muted_foreground).truncate()),
        )
        .child(sw)
}

fn weekly_brief_row_state(s: &App, business_id: &str) -> (bool, bool, String) {
    match s.brief_settings.rows.get(business_id) {
        Some(r) if r.saving => (r.enabled(), true, "Saving…".into()),
        Some(r) if matches!(r.load, Load::Loading) => (false, true, "Loading…".into()),
        Some(r) => match &r.load {
            Load::Ready(Some(schedule)) => (
                schedule.enabled,
                false,
                if schedule.enabled {
                    format!("Next {}", crate::format::date_time(&schedule.next_run_at))
                } else {
                    "Off".into()
                },
            ),
            Load::Ready(None) => (false, false, "Off".into()),
            Load::Failed(e) => (false, false, e.clone()),
            _ => (false, true, "Loading…".into()),
        },
        None => (false, true, "Loading…".into()),
    }
}

fn weekly_brief_button(s: &App, t: &Theme) -> El {
    let open = s.menu == Some(Menu::WeeklyBrief);
    let summary = weekly_brief_summary(s);
    row()
        .key("settings-weekly-brief")
        .h(28.0)
        .px(10.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .border(1.0, t.border)
        .fill(if open { t.accent } else { t.card })
        .hover(t.accent)
        .role("button")
        .label("Weekly brief schedules")
        .expanded(open)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .max_w(240.0)
        .on_press(|s: &mut App| {
            s.menu = if s.menu == Some(Menu::WeeklyBrief) {
                None
            } else {
                Some(Menu::WeeklyBrief)
            };
        })
        .child(label(summary, type_::SM_13, t.foreground).truncate())
        .child(ico(&icons::CHEVRONS_UP_DOWN, 12.0, t.muted_foreground))
}

/// Per-business weekly brief switches, opened from Settings → Agent.
pub fn weekly_brief_menu(s: &App, t: &Theme) -> El {
    let (surface, rim) = if t.dark {
        (crate::theme::hex("#303030"), crate::theme::hex("#414141"))
    } else {
        (t.popover, t.border)
    };
    let mut rows = col().w_full().gap(0.0).role("menu").label("Weekly brief by business");
    for (i, b) in s.businesses.iter().enumerate() {
        if i > 0 {
            rows = rows.child(el().w_full().h(1.0).mx(8.0).fill(t.border));
        }
        let (on, busy, detail) = weekly_brief_row_state(s, &b.id);
        rows = rows.child(weekly_brief_menu_item(t, &b.name, &b.id, on, busy, &detail));
    }
    let list = col()
        .key("weekly-brief-list")
        .w_full()
        .max_h(256.0)
        .mt(4.0)
        .px(4.0)
        .py(6.0)
        .child(rows)
        .scroll(ScrollSpec { stick_bottom: false });
    shadows(
        col()
            .key("weekly-brief-menu")
            .w(336.0)
            .padding(8.0)
            .radius(12.0)
            .fill(surface)
            .border(1.0, rim)
            .child(label("Weekly brief by business", type_::SM_MEDIUM, t.foreground).px(8.0).pb(4.0))
            .child(list),
        &t.float_shadow,
    )
    .role("dialog")
    .label("Weekly brief by business")
    .anchored("settings-weekly-brief".to_string(), Side::Bottom, Align::End, 6.0)
    .modal(true, |s: &mut App| s.menu = None)
}

fn weekly_brief(s: &App, t: &Theme) -> El {
    let summary = weekly_brief_summary(s);
    let note = if s.businesses.is_empty() {
        "Add a business to schedule a weekly brief.".into()
    } else {
        format!("{summary}. Each business has its own schedule.")
    };
    group(
        t,
        "weekly-brief",
        "Scheduling",
        Some("OpenRecord can draft a weekly brief in each business's chat."),
        vec![setting(
            t,
            "Weekly brief",
            Some(note),
            if s.businesses.is_empty() { None } else { Some(weekly_brief_button(s, t)) },
        )],
    )
}

fn tasks(s: &App, t: &Theme) -> El {
    let Some(b) = s.active_business().filter(|_| !s.general) else {
        return col().w_full().child(label("Choose a business in the workspace before setting up its tasks.", type_::SM, t.muted_foreground));
    };
    let body = col().w_full().gap(16.0).child(label(format!("For {}", b.name), type_::SM_MEDIUM, t.foreground));
    let body=body.child(row().gap(8.0)
        .child(button(t,"tasks-recurring-tab","Recurring tasks",if s.channel_setup.as_ref().is_some_and(|p|p.kind==crate::channel_setup::Kind::RecurringTasks) {Variant::Primary}else{Variant::Outline}).on_press(|s:&mut App|s.open_channel("recurring_tasks")))
        .child(button(t,"tasks-workflows-tab","Workflows",if s.channel_setup.as_ref().is_some_and(|p|p.kind==crate::channel_setup::Kind::Workflows) {Variant::Primary}else{Variant::Outline}).on_press(|s:&mut App|s.open_channel("workflows"))));
    match s.channel_setup.as_ref().filter(|p| matches!(p.kind,crate::channel_setup::Kind::RecurringTasks | crate::channel_setup::Kind::Workflows)) {
        Some(_) => body.child(crate::ui::channel_setup::view(s, t)),
        None => body.child(button(t, "open-recurring-tasks-page", "New recurring task", Variant::Primary).on_press(|s: &mut App| s.open_channel("recurring_tasks"))),
    }
}

fn integrations(s: &App,t: &Theme)->El {
    let mut body=col().w_full().gap(16.0);
    if let Some(b)=s.active_business().filter(|_|!s.general) {body=body.child(label(format!("For {}",b.name),type_::SM_MEDIUM,t.foreground));}
    else {return body.child(label("Choose a business in the workspace before connecting its tools.",type_::SM,t.muted_foreground));}
    for (key,name,description) in [("mcp_linear","Linear","Official Linear MCP server, using a restricted API key or OAuth access token."),("mcp_jira","Jira / Atlassian","Official Atlassian MCP server, using your email and an administrator-enabled API token."),("mcp","Other MCP server","A trusted HTTPS server with an optional bearer token.")] {
        let mark = match key { "mcp_linear" => "linear", "mcp_jira" => "jira", _ => "mcp" };
        body=body.child(row().w_full().gap(12.0).center_y()
            .child(crate::ui::channels::mark(t,mark,32.0))
            .child(col().grow(1.0).min_w(0.0).gap(2.0).child(label(name,type_::SM_MEDIUM,t.foreground)).child(label(description,type_::XS,t.muted_foreground).wrap()))
            .child(button(t,&format!("connect-{key}"),"Connect or manage",Variant::Outline).on_press(move |s: &mut App|s.open_channel(key))));
    }
    body=body.child(row().child(button(t,"review-external-actions","Review external actions",Variant::Outline).on_press(|s:&mut App|s.open_channel("native_actions"))));
    if s.channel_setup.as_ref().is_some_and(|p|matches!(p.kind,crate::channel_setup::Kind::NativeActions|crate::channel_setup::Kind::Mcp|crate::channel_setup::Kind::McpLinear|crate::channel_setup::Kind::McpJira)) {body=body.child(crate::ui::channel_setup::view(s,t));}
    body
}
fn agent(s: &App, t: &Theme, k: &Kit) -> El {
    let style = s.prefs.response_style;
    col()
        .w_full()
        .gap(20.0)
        .child(group(
            t,
            "responses",
            "Responses",
            Some("How the agent writes to you. It always says what it checked and what it couldn't."),
            vec![setting(
                t,
                "Response style",
                Some(style.description().into()),
                Some(choice(t, "response-style", style, &[(Style::Friendly, "Friendly"), (Style::Concise, "Concise"), (Style::Detailed, "Detailed")], |s, v| s.set_pref(|p| p.response_style = v))),
            )],
        ))
        .child(group(t,"outside-tool-servers","Outside tool servers",Some("Connect a trusted MCP server for read-only tools, with an optional encrypted bearer token."),vec![setting(t,"MCP servers",Some("Linear, Jira and other trusted servers for the selected business.".into()),Some(button(t,"open-mcp-settings","Manage",Variant::Outline).disabled(s.active.is_none() || s.general).on_press(|s: &mut App| { s.show_settings(SettingsPage::Integrations); })))]))
        .child(group(t,"desktop-notifications","Notifications",Some("While this app is running in the background, notify when a turn finishes or a decision needs you. Notifications contain no client or conversation content."),vec![setting(t,"Mac notifications",Some(crate::notifications::status().into()),Some(switch(t,"pref-notifications","Mac notifications",s.prefs.desktop_notifications,|s| { let enabled=!s.prefs.desktop_notifications; if enabled { crate::notifications::enable(); } s.set_pref(|p|p.desktop_notifications=enabled); })))]))
        .child(weekly_brief(s, t))
        .child(group(t,"recurring-tasks","Recurring tasks",Some("Create daily or weekly work for the selected business, including competitor and buying-signal watches."),vec![setting(t,"Recurring tasks",Some("Daily or weekly work for the selected business.".into()),Some(button(t,"open-recurring-tasks","Manage",Variant::Outline).disabled(s.active.is_none() || s.general).on_press(|s: &mut App| s.show_settings(SettingsPage::Tasks))))]))
        .child(group(
            t,
            "composer-prefs",
            "Composer",
            None,
            vec![
                setting(
                    t,
                    "Send with Return",
                    Some("When off, Return adds a new line and ⌘ Return sends.".into()),
                    Some(switch(t, "pref-enter", "Send with Return", s.prefs.enter_to_send, |s| s.set_pref(|p| p.enter_to_send = !p.enter_to_send))),
                ),
                setting(
                    t,
                    "Voice input",
                    Some("Show the microphone button. Speech is turned into text by macOS dictation.".into()),
                    Some(switch(t, "pref-voice", "Voice input", s.prefs.voice_input, |s| s.set_pref(|p| p.voice_input = !p.voice_input))),
                ),
            ],
        ))
        .child(group(
            t,
            "helpers",
            "Helpers",
            Some("The agent can hand part of a task to a helper, such as an independent reviewer, and reads its result before answering."),
            vec![setting(t, "Helper model", Some(helper_model_note(s)), Some(helper_model_button(s, t)))],
        ))
        .children(s.active_business().map(|b| memory(s, t, k, &b.name)))
        .children(s.active_business().map(|b| research_spending(s, t, &b.name)))
        .child(connection(s, t))
        .children(pairing(s, t))
        .child(group(
            t,
            "agent-privacy",
            "Privacy",
            Some("Subscription credentials stay on each computer. The server stores provider status, account labels, and conversation data. Hosted-provider keys stay on the server."),
            vec![
                setting(t, "Pairing codes", Some("Work once, expire in ten minutes, and are shown only here, never stored.".into()), None),
                setting(t, "Provider selection", Some("Remembered in this app only, never a credential, and checked by the server on every turn.".into()), None),
            ],
        ))
}

/// What the helper model setting does with the current choice.
fn helper_model_note(s: &App) -> String {
    match s.prefs.helper_model.as_deref() {
        None => "The agent picks a model for each helper. Choose one to always use it, for example a different model for an independent review.".into(),
        Some("chat") => "Helpers use the same model as the chat that started them.".into(),
        Some(_) if s.helper_selection().is_none() && s.catalog.ready().is_some() => "That model isn't available right now, so the agent picks one until it is back.".into(),
        Some(_) => "Every helper runs on this model, whatever the agent would pick.".into(),
    }
}

/// The button that opens the model picker for helpers, beside its setting.
fn helper_model_button(s: &App, t: &Theme) -> El {
    let open = s.menu == Some(crate::state::Menu::HelperModel);
    row()
        .key("settings-helper-model")
        .h(28.0)
        .px(10.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .border(1.0, t.border)
        .fill(if open { t.accent } else { t.card })
        .hover(t.accent)
        .role("button")
        .label("Helper model")
        .expanded(open)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .max_w(240.0)
        .on_press(|s: &mut App| {
            s.menu = if s.menu == Some(crate::state::Menu::HelperModel) { None } else { Some(crate::state::Menu::HelperModel) };
            s.model_query = None;
            s.model_filter = None;
            if s.catalog.ready().is_none() {
                s.open_model_menu();
                s.menu = Some(crate::state::Menu::HelperModel);
            }
        })
        .child(label(s.helper_model_name(), type_::SM_13, t.foreground).truncate())
        .child(ico(&icons::CHEVRONS_UP_DOWN, 12.0, t.muted_foreground))
}

/// What the agent remembers about the business on screen.
fn memory(s: &App, t: &Theme, k: &Kit, business: &str) -> El {
    let mut rows: Vec<El> = Vec::new();
    match &s.memory {
        Load::Ready(notes) if notes.is_empty() => rows.push(
            row()
                .w_full()
                .padding(14.0)
                .gap(8.0)
                .center_y()
                .child(ico(&icons::BRAIN, 16.0, t.muted_foreground))
                .child(label("Nothing saved yet. Tell the agent what to keep in mind, or add a note below.", type_::SM_13, t.muted_foreground).wrap()),
        ),
        Load::Ready(notes) => {
            for n in notes {
                let id = n.id.clone();
                let who = if n.source == "OPERATOR" { "Added by your team" } else { "Saved by the agent" };
                let when = crate::format::date(&n.created_at);
                rows.push(
                    row()
                        .key(format!("note-{}", n.id))
                        .w_full()
                        .padding(14.0)
                        .gap(12.0)
                        .items_start()
                        .child(row().px(8.0).py(2.0).radius(10.0).fill(t.accent).child(label(kind_label(&n.kind), type_::XS_MEDIUM, t.muted_foreground)))
                        .child(col().grow(1.0).min_w(0.0).gap(2.0).child(label(n.text.clone(), type_::SM, t.foreground).wrap()).child(label(format!("{who}, {when}"), type_::XS, t.muted_foreground)))
                        .child(
                            row()
                                .key(format!("forget-{}", n.id))
                                .size(28.0, 28.0)
                                .radius(6.0)
                                .center()
                                .role("button")
                                .label("Forget this note")
                                .help("Forget")
                                .cursor(Cursor::Pointer)
                                .hover(t.hover_tint)
                                .on_press(move |s: &mut App| s.forget_memory(&id))
                                .child(ico(&icons::X, 14.0, t.muted_foreground)),
                        ),
                );
            }
        }
        Load::Failed(e) => rows.push(setting(t, "Couldn't load the notes", Some(e.clone()), None)),
        _ => rows.push(label("Loading", type_::SM_13, t.muted_foreground).padding(14.0)),
    }
    let kind = s.memory_kind % NOTE_KINDS.len();
    let kind_chip = row()
        .key("note-kind")
        .h(32.0)
        .px(10.0)
        .gap(6.0)
        .radius(8.0)
        .center_y()
        .fill(t.control)
        .role("button")
        .label("Kind of note")
        .help("Change the kind of note")
        .cursor(Cursor::Pointer)
        .on_press(|s: &mut App| s.memory_kind = (s.memory_kind + 1) % NOTE_KINDS.len())
        .child(label(NOTE_KINDS[kind].1, type_::XS_MEDIUM, t.foreground))
        .child(ico(&icons::CHEVRONS_UP_DOWN, 12.0, t.muted_foreground));
    let input = text_input(&s.memory_text, type_::XS)
        .key("note-text")
        .placeholder("For example: always write in Indonesian", t.muted_foreground)
        .label("Note")
        .w_full()
        .color(t.foreground)
        .on_edit(|s: &mut App| &mut s.memory_text)
        .on_submit(|s: &mut App, _tx| s.add_memory());
    let can = !s.memory_text.text.trim().is_empty();
    let _ = k;
    rows.push(
        row()
            .key("note-add")
            .w_full()
            .padding(14.0)
            .gap(8.0)
            .center_y()
            .child(shadows(kind_chip, &t.control_shadow))
            .child(shadows(row().grow(1.0).min_w(0.0).h(32.0).px(10.0).radius(8.0).center_y().fill(t.control).child(input), &t.control_shadow))
            .child(small_button(t, "note-save", "Add note").disabled(!can).opacity(if can { 1.0 } else { 0.5 }).on_press(|s: &mut App| s.add_memory())),
    );
    group(
        t,
        "memory",
        &format!("What the agent remembers about {business}"),
        Some("Notes the agent reads at the start of every chat for this business. It saves them when you state a preference or decision, or when results teach something. They guide it; they are not facts it can quote."),
        rows,
    )
}

/// What the business on screen may spend on research paid from OpenRecord's accounts.
fn research_spending(s: &App, t: &Theme, business: &str) -> El {
    use crate::settings::dollars;
    let mut rows: Vec<El> = Vec::new();
    match &s.research_spend {
        Load::Ready(spend) => {
            let b = &spend.budget;
            let resets = crate::format::date(&b.resets_at);
            rows.push(setting(
                t,
                "Spent this month",
                Some(match b.limit_micro {
                    Some(l) => format!("{} of the {} limit. It starts again on {resets}.", dollars(b.spent_micro), dollars(l)),
                    None => format!("{} so far, with no monthly limit. Research credit left on the account: {}.", dollars(b.spent_micro), dollars(spend.balance_micro)),
                }),
                None,
            ));
            let input = text_input(&s.research_limit, type_::XS)
                .key("research-limit")
                .placeholder("No limit", t.muted_foreground)
                .label("Monthly research limit in dollars")
                .w_full()
                .color(t.foreground)
                .on_edit(|s: &mut App| &mut s.research_limit)
                .on_submit(|s: &mut App, _tx| s.save_research_limit());
            let busy = s.research_limit_busy;
            rows.push(
                row()
                    .key("research-limit-row")
                    .w_full()
                    .padding(14.0)
                    .gap(8.0)
                    .center_y()
                    .child(col().grow(1.0).min_w(0.0).gap(2.0)
                        .child(label("Monthly limit", type_::SM, t.foreground))
                        .child(label("In dollars. A paid call that would go over it is refused until next month. Leave it empty for no limit.", type_::XS, t.muted_foreground).wrap()))
                    .child(shadows(row().w(120.0).h(32.0).px(10.0).radius(8.0).center_y().fill(t.control).child(label("$", type_::XS, t.muted_foreground)).child(input), &t.control_shadow))
                    .child(small_button(t, "research-limit-save", if busy { "Saving…" } else { "Save" }).disabled(busy).opacity(if busy { 0.5 } else { 1.0 }).on_press(|s: &mut App| s.save_research_limit())),
            );
            if let Some(e) = &s.research_limit_error {
                rows.push(label(e.clone(), type_::XS, t.wrong).wrap().padding(14.0).live_region(rune::LiveRegion::Polite));
            }
        }
        Load::Failed(e) => rows.push(setting(t, "Couldn't load research spending", Some(e.clone()), None)),
        _ => rows.push(label("Loading", type_::SM_13, t.muted_foreground).padding(14.0)),
    }
    group(
        t,
        "research-spending",
        &format!("Research spending for {business}"),
        Some("Paid research the agent runs on OpenRecord's provider accounts. Research on the business's own connections or public sources is never charged and never limited."),
        rows,
    )
}

/// The models this app can use: the hosted default and the subscriptions on your computers.
fn connection(s: &App, t: &Theme) -> El {
    let mut rows: Vec<El> = Vec::new();
    match &s.providers {
        Load::Ready(cat) => {
            let hosted_logo = cat.hosted.as_ref().map(|h| brands::logo(t, &brands::model_brand(&h.model, &h.provider), 20.0));
            rows.push(setting_icon(
                t,
                hosted_logo,
                "OpenRecord hosted",
                Some(cat.hosted.as_ref().map(|h| format!("{}, {}", h.provider, h.model)).unwrap_or_else(|| "No hosted provider is configured on this server.".into())),
                Some(muted(t, if cat.hosted.is_some() { "Available" } else { "Not configured" })),
            ));
            if cat.local && !cat.bridges.iter().any(|b| b.managed) {
                rows.push(setting_icon(
                    t,
                    Some(ico(&icons::LAPTOP, 20.0, t.muted_foreground)),
                    "This computer",
                    Some("Use the Codex, Claude Code, OpenCode or Cursor already signed in here, and CLIProxyAPI if it is installed. No pairing code needed.".into()),
                    Some(button(t, "connect-local", "Connect", Variant::Primary).h(28.0).px(10.0).on_press(|s: &mut App| s.change_provider(ProviderChange::StartLocal))),
                ));
            }
            for b in cat.machines() {
                rows.extend(machine(s, t, cat, b));
            }
            if cat.bridges.is_empty() && !cat.local {
                rows.push(setting(t, "Computers", Some("No computer is connected yet. Connect one below to use the AI subscriptions signed in there.".into()), None));
            }
        }
        Load::Failed(e) => rows.push(setting(t, "Couldn't load providers", Some(e.clone()), Some(small_button(t, "providers-retry", "Retry").on_press(|s: &mut App| s.show_settings(SettingsPage::Agent))))),
        _ => rows.push(label("Checking provider status…", type_::XS, t.muted_foreground).padding(14.0)),
    }
    group(t, "connection", "Connection", Some("The models this app can use: a hosted default, and the AI subscriptions on your computers."), rows)
}

fn setting_icon(t: &Theme, icon: Option<El>, name: &str, description: Option<String>, control: Option<El>) -> El {
    let mut title = row().gap(8.0).center_y();
    if let Some(i) = icon {
        title = title.child(i);
    }
    title = title.child(label(name.to_string(), type_::SM_MEDIUM, t.foreground));
    let mut left = col().min_w(0.0).max_w(420.0).gap(2.0).shrink().child(title);
    if let Some(d) = description {
        left = left.child(label(d, type_::SM_13, t.muted_foreground).wrap());
    }
    let mut r = row()
        .w_full()
        .min_h(80.0)
        .padding(14.0)
        .gap(16.0)
        .center_y()
        .child(left)
        .child(el().grow(1.0).min_w(8.0).shrink());
    if let Some(c) = control {
        r = r.child(c.shrink());
    }
    r
}

/// One computer and the providers on it; an offline one folds to one line.
fn machine(s: &App, t: &Theme, cat: &Catalog, b: &Bridge) -> Vec<El> {
    let missing: Vec<String> = cat.missing(&b.id).iter().map(|i| i.name.clone()).collect();
    let note = if s.confirming_revoke.as_deref() == Some(b.id.as_str()) {
        Some(if b.managed { "This turns off every provider here and stops work in progress. The agent can't use them until you connect again.".to_string() } else { "This removes the computer and turns off its providers. It has to be paired again to come back.".to_string() })
    } else if !b.online {
        Some(if b.managed { "OpenRecord starts it again by itself; this clears once it reconnects.".to_string() } else { "Not connected. Start the bridge on that computer again, or remove it here.".to_string() })
    } else if !missing.is_empty() {
        Some(format!("Not installed here: {}", missing.join(", ")))
    } else {
        None
    };
    let title = row()
        .gap(8.0)
        .center_y()
        .child(ico(if b.managed { &icons::LAPTOP } else { &icons::MONITOR }, 20.0, t.muted_foreground))
        .child(label(if b.managed { "This computer".to_string() } else { b.name.clone() }, type_::SM_MEDIUM, t.foreground))
        .child(el().size(6.0, 6.0).radius(3.0).fill(if b.online { t.supported } else { t.muted_foreground.alpha(0.4) }))
        .child(label(if b.online { "Online" } else { "Offline" }, type_::SM, t.muted_foreground));
    let mut left = col().grow(1.0).min_w(0.0).gap(2.0).child(title);
    if let Some(n) = note {
        left = left.child(label(n, type_::SM_13, t.muted_foreground).wrap());
    }
    let mut out = vec![row()
        .key(format!("machine-{}", b.id))
        .w_full()
        .min_h(80.0)
        .padding(14.0)
        .gap(20.0)
        .center_y()
        .child(left)
        .child(revoke(s, t, b))];
    if b.online {
        for i in cat.found(&b.id) {
            out.push(instance(s, t, i, b.managed));
        }
    }
    out
}

/// Disconnecting turns off every provider on that computer and stops its
/// running work until it is connected again, so it takes a second press.
fn revoke(s: &App, t: &Theme, b: &Bridge) -> El {
    let id = b.id.clone();
    let name = if b.managed { "Disconnect" } else { "Remove" };
    if s.confirming_revoke.as_deref() != Some(b.id.as_str()) {
        return small_button(t, &format!("revoke-{}", b.id), name).on_press(move |s: &mut App| s.confirming_revoke = Some(id.clone()));
    }
    row()
        .gap(8.0)
        .center_y()
        .child(button(t, &format!("revoke-cancel-{}", b.id), "Keep connected", Variant::Ghost).h(28.0).px(10.0).on_press(|s: &mut App| s.confirming_revoke = None))
        .child(small_button(t, &format!("revoke-confirm-{}", b.id), name).on_press(move |s: &mut App| s.change_provider(ProviderChange::Revoke(id.clone()))))
}

/// A provider on a computer: its state, a refresh, the switch, and which models the chat offers.
fn instance(s: &App, t: &Theme, i: &Instance, managed: bool) -> El {
    let logo = brands::mark(t, if i.driver == "claude" { "claude-code" } else { &i.driver }, 20.0);
    let mut left = col().grow(1.0).min_w(0.0).gap(4.0).child(row().gap(8.0).center_y().child(logo).child(label(i.name.clone(), type_::SM_MEDIUM, t.foreground)));
    if i.enabled {
        let status = i.status();
        let version = i.version.as_ref().map(|v| format!("{} {v}", crate::chat::driver_name(&i.driver))).unwrap_or_else(|| "version unknown".into());
        left = left.child(label(format!("{status}, {version}, {}", i.model_count()), type_::SM_13, if status == "Authentication failed" { t.wrong } else { t.muted_foreground }).wrap());
        if i.installed && i.auth != "authenticated" && i.driver != "cliproxy" {
            let cmd = i.login_command(managed);
            left = left.child(label(if i.auth == "unauthenticated" { "Signed out. Sign in on that computer, then refresh here:" } else { "Sign-in state is unknown. If a turn fails, sign in with:" }, type_::XS11, t.muted_foreground)).child(copy_command(t, &format!("login-{}", i.id), &cmd));
        }
    } else {
        left = left.child(label(format!("Off, {} model{} available", i.models.len(), if i.models.len() == 1 { "" } else { "s" }), type_::SM_13, t.muted_foreground));
    }
    let mut controls = row().gap(8.0).center_y();
    if i.enabled {
        let id = i.id.clone();
        controls = controls.child(
            row()
                .key(format!("refresh-{}", i.id))
                .size(28.0, 28.0)
                .radius(6.0)
                .center()
                .role("button")
                .label(format!("Refresh {}", i.name))
                .help("Refresh state and models")
                .cursor(Cursor::Pointer)
                .hover(t.hover_tint)
                .on_press(move |s: &mut App| s.change_provider(ProviderChange::Refresh(id.clone())))
                .child(ico(&icons::REFRESH_CW, 14.0, t.muted_foreground)),
        );
    }
    let (id, on) = (i.id.clone(), i.enabled);
    controls = controls.child(switch(t, &format!("enable-{}", i.id), &format!("Turn {} {}", i.name, if on { "off" } else { "on" }), on, move |s| s.change_provider(ProviderChange::Enable(id.clone(), !on))));
    let mut c = col()
        .key(format!("instance-{}", i.id))
        .w_full()
        .pl(40.0)
        .pr(14.0)
        .py(14.0)
        .gap(8.0)
        .child(row().w_full().gap(24.0).center_y().child(left).child(controls));
    if i.enabled && i.models_truncated {
        c = c.child(label(format!("This provider's catalog was too large. Only the first {} models are available here.", i.models.len()), type_::XS, t.muted_foreground));
    }
    if i.enabled && !i.models.is_empty() {
        c = c.child(model_choices(s, t, i));
    }
    c
}

/// Which of a provider's models the chat offers.
fn model_choices(s: &App, t: &Theme, i: &Instance) -> El {
    let open = s.open_models.contains(&i.id);
    let key = i.id.clone();
    let toggle = row()
        .key(format!("models-{}", i.id))
        .gap(4.0)
        .center_y()
        .role("button")
        .expanded(open)
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut App| {
            if !s.open_models.remove(&key) {
                s.open_models.insert(key.clone());
            }
        })
        .child(ico(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 14.0, t.muted_foreground))
        .child(label(format!("Choose models ({} of {} on)", i.models_on(), i.models.len()), type_::XS_MEDIUM, t.muted_foreground));
    let mut c = col().w_full().gap(8.0).child(toggle);
    if open {
        let mut list = col().w_full().radius(8.0).fill(t.accent.alpha(0.5)).clip_rounded(8.0);
        for (n, m) in i.models.iter().enumerate() {
            if n > 0 {
                list = list.child(el().w_full().h(1.0).fill(t.border));
            }
            let on = i.model_on(&m.id);
            let (id, model) = (i.id.clone(), m.id.clone());
            let name = if m.name.is_empty() { m.id.clone() } else { m.name.clone() };
            let mut text_ = col().grow(1.0).min_w(0.0).child(label(name.clone(), type_::SM_13, t.foreground).truncate());
            if m.name != m.id && !m.name.is_empty() {
                text_ = text_.child(label(m.id.clone(), type_::XS11, t.muted_foreground).truncate());
            }
            list = list.child(
                row()
                    .key(format!("model-switch-{}-{}", i.id, m.id))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .gap(12.0)
                    .center_y()
                    .child(text_)
                    .child(switch(t, &format!("model-on-{}-{}", i.id, m.id), &format!("{} {name}", if on { "Turn off" } else { "Turn on" }), on, move |s| {
                        s.change_provider(ProviderChange::Model(id.clone(), model.clone(), !on))
                    })),
            );
        }
        c = c.child(list);
        if i.models_on() == 0 {
            c = c.child(label(format!("Every model is off, so the chat won't offer {}.", i.name), type_::XS, t.muted_foreground));
        }
    }
    c
}

fn copy_command(t: &Theme, key: &str, cmd: &str) -> El {
    let value = cmd.to_string();
    row()
        .key(key.to_string())
        .w_full()
        .gap(4.0)
        .center_y()
        .child(label(cmd.to_string(), type_::XS.mono(), t.muted_foreground).truncate().px(8.0).py(4.0).radius(6.0).fill(t.accent).grow(1.0).min_w(0.0))
        .child(
            row()
                .key(format!("{key}-copy"))
                .size(28.0, 28.0)
                .radius(6.0)
                .center()
                .role("button")
                .label("Copy")
                .help("Copy")
                .cursor(Cursor::Pointer)
                .hover(t.hover_tint)
                .on_press_tx(move |s: &mut App, tx| {
                    tx.copy(value.clone());
                    s.notice = Some("Copied.".into());
                })
                .child(ico(&icons::COPY, 14.0, t.muted_foreground)),
        )
}

/// Connecting another computer: a one-time code and a prompt for its coding agent.
fn pairing(s: &App, t: &Theme) -> Option<El> {
    let local = s.providers.ready().is_some_and(|c| c.local);
    let api = crate::state::api_base();
    let origin = crate::ui::shell::web_url(&api);
    let body = match &s.pairing {
        Load::Ready(p) => {
            let prompt = crate::settings::setup_prompt(&p.code, &p.expires_at, &origin);
            let cmd = format!("node openrecord-bridge.mjs pair --server {origin} --code {}", p.code);
            col()
                .w_full()
                .padding(14.0)
                .gap(10.0)
                .child(label(format!("The code works once and expires at {}. Paste the prompt into the coding agent on that computer, or run the command there.", crate::format::date_time(&p.expires_at)), type_::SM_13, t.muted_foreground).wrap())
                .child(copy_command(t, "pair-command", &cmd))
                .child(row().gap(8.0).child(small_button(t, "pair-prompt", "Copy setup prompt").on_press_tx(move |s: &mut App, tx| {
                    tx.copy(prompt.clone());
                    s.notice = Some("Setup prompt copied.".into());
                })))
        }
        Load::Loading => col().w_full().padding(14.0).child(label("Making a pairing code…", type_::SM_13, t.muted_foreground)),
        Load::Failed(e) => col().w_full().padding(14.0).child(label(format!("Couldn't make a pairing code ({e})."), type_::SM_13, t.wrong).wrap()),
        Load::Idle => setting(t, "Pair a computer", Some("Make a one-time code, then run the bridge on the computer with your AI subscriptions.".into()), Some(small_button(t, "pair-new", "Get a code").on_press(|s: &mut App| s.new_pairing()))),
    };
    Some(group(
        t,
        "pair",
        if local { "Another computer" } else { "Connect a computer" },
        Some("Use the AI subscriptions signed in on another computer. Their credentials stay there; only the provider status comes here."),
        vec![body],
    ))
}

// ---- Checks, shortcuts, account, privacy, about -----------------------------

fn shortcuts(s: &App,t: &Theme) -> El {
    let mut body=col().w_full().gap(8.0).child(label("Choose a shortcut, then press a key with Command, Control, or Option. Escape cancels. Return sends and Shift-Return inserts a new line, according to your Composer setting.",type_::XS,t.muted_foreground).wrap());
    for command in crate::shortcuts::COMMANDS {
        let command=*command;
        let current=if s.shortcut_recording==Some(command) { "Press shortcut…".into() } else { s.prefs.binding(command).map(|b|b.label()).unwrap_or_else(||"Unassigned".into()) };
        body=body.child(row().w_full().center_y().gap(8.0).py(8.0)
            .child(label(command.title(),type_::SM,t.foreground).grow(1.0))
            .child(button(t,&format!("bind-{}",command.key()),&current,Variant::Outline).on_press(move |s: &mut App|s.shortcut_recording=Some(command)))
            .child(button(t,&format!("unbind-{}",command.key()),"Unassign",Variant::Ghost).on_press(move |s: &mut App|s.set_pref(|p|{p.shortcuts.insert(command.key().into(),None);})))
            .child(button(t,&format!("reset-{}",command.key()),"Reset",Variant::Ghost).on_press(move |s: &mut App|{if let Err(error)=s.prefs.reset_shortcut(command){s.notice=Some(error);}else{s.set_pref(|_|{});}})));
    }
    body
}

fn remote_devices(s: &App,t: &Theme)->El {
    let mut rows=vec![label("Create a one-use link for your own phone or other device. It grants your account access for up to 30 days. Keep the link private. It expires in five minutes. The server must already be reachable over HTTPS; this does not expose this Mac or create a tunnel.",type_::XS,t.muted_foreground).wrap(),
        button(t,"create-device-invite","Create pairing link",Variant::Outline).on_press(|s: &mut App|{s.device_invitation=None;s.net.device_invitation();}),
        button(t,"refresh-devices","Refresh devices",Variant::Ghost).on_press(|s: &mut App|s.net.remote_devices())];
    if let Some(link)=&s.device_invitation {rows.push(copy_command(t,"device-link",link));}
    match &s.remote_devices {
        Load::Ready(v)=>{
            if v["remoteReady"]!=true {rows.push(label("This server uses a local address. Configure APP_BASE_URL with your reachable HTTPS server before pairing a phone.",type_::XS,t.partial).wrap());}
            for d in v["devices"].as_array().into_iter().flatten() {
                let id=d["id"].as_str().unwrap_or_default().to_string();
                rows.push(row().w_full().gap(8.0).center_y().child(label(format!("{} · {}",d["label"].as_str().unwrap_or("Device"),if d["active"]==true {"Access enabled"}else{"Access ended"}),type_::XS,t.foreground).grow(1.0).wrap())
                    .child(button(t,&format!("revoke-device-{id}"),"Revoke",Variant::Outline).disabled(d["active"]!=true).on_press(move |s: &mut App|s.net.revoke_device(id.clone(),false))));
            }
            for d in v["invitations"].as_array().into_iter().flatten() {
                let id=d["id"].as_str().unwrap_or_default().to_string();
                rows.push(row().w_full().gap(8.0).child(label(format!("Unused link · expires {}",d["expires_at"].as_str().unwrap_or("soon")),type_::XS,t.muted_foreground).grow(1.0).wrap())
                    .child(button(t,&format!("revoke-invite-{id}"),"Revoke link",Variant::Ghost).on_press(move |s: &mut App|{s.device_invitation=None;s.net.revoke_device(id.clone(),true);})));
            }
        },
        Load::Failed(e)=>rows.push(label(e.clone(),type_::XS,t.wrong).wrap()),
        _=>rows.push(label("Refresh to load signed-in devices.",type_::XS,t.muted_foreground)),
    }
    group(t,"remote-devices","Remote devices",None,rows)
}
fn account(s: &App, t: &Theme) -> El {
    let email = s.account_email.clone();
    let id_value = |v: Option<String>| match v {
        Some(v) => copy_command(t, &format!("id-{v}"), &v).w(300.0),
        None => muted(t, if matches!(s.identity, Load::Failed(_)) { "Unavailable" } else { "Loading" }),
    };
    let me = s.identity.ready();
    col()
        .w_full()
        .gap(20.0)
        .child(remote_devices(s,t))
        .child(shadows(
            row()
                .key("account-card")
                .w_full()
                .min_h(80.0)
                .padding(14.0)
                .gap(16.0)
                .center_y()
                .radius(10.0)
                .fill(t.card)
                .child(account_tile(t, s.account_email.as_deref(), 40.0))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .child(label(email.clone().unwrap_or_else(|| "Your account".into()), type_::SM_MEDIUM, t.foreground).truncate())
                        .child(label("Signed in with email and password", type_::XS, t.muted_foreground))
                        .children(if let Load::Failed(e) = &s.identity { Some(label(format!("Could not verify session ({e})"), type_::XS, t.wrong)) } else { None }),
                ),
            &t.card_shadow,
        ))
        .child(group(
            t,
            "sign-in",
            "Sign-in details",
            Some("Changing your email or password is not available in the app yet."),
            vec![setting(t, "Email", Some(email.unwrap_or_else(|| "Sign in again on this Mac to show it here.".into())), None), setting(t, "Password", Some("Set when the account was created.".into()), None)],
        ))
        .child(group(
            t,
            "session",
            "Session",
            None,
            vec![setting(
                t,
                "This Mac",
                Some("Signed in. The session is kept between launches.".into()),
                Some(small_button(t, "settings-sign-out", "Sign out").on_press(|s: &mut App| {
                    s.close_settings();
                    s.sign_out();
                })),
            )],
        ))
        .child(group(
            t,
            "identifiers",
            "Identifiers",
            Some("Useful when reporting a problem."),
            vec![setting(t, "Account ID", None, Some(id_value(me.map(|m| m.account_id.clone())))), setting(t, "User ID", None, Some(id_value(me.map(|m| m.user_id.clone()))))],
        ))
}

fn privacy(t: &Theme) -> El {
    col()
        .w_full()
        .gap(20.0)
        .child(group(
            t,
            "leaves",
            "What leaves this app",
            None,
            vec![
                setting(t, "Buyer questions", Some("Running a check sends the question text to the provider you pick. Mock checks stay on the server and cost nothing.".into()), None),
                setting(t, "Provider keys", Some("Keys live only on the server. They are never sent to this app or stored with your data.".into()), None),
                setting(t, "Attached files", Some("Files you attach to a message are sent to the agent with it, as text.".into()), None),
            ],
        ))
        .child(group(
            t,
            "kept",
            "What is kept",
            None,
            vec![
                setting(t, "Answer history", Some("Every AI answer is kept exactly as it came in and can't be edited. New ratings are added on top, so nothing is rewritten.".into()), None),
                setting(
                    t,
                    "Preferences",
                    Some("Settings on this screen are saved on this Mac only.".into()),
                    Some(small_button(t, "reset-prefs", "Reset preferences").on_press(|s: &mut App| {
                        s.set_pref(|p| *p = crate::prefs::Prefs::default());
                        s.notice = Some("Preferences reset.".into());
                    })),
                ),
            ],
        ))
}

fn about(t: &Theme) -> El {
    group(
        t,
        "about-group",
        "OpenRecord",
        None,
        vec![
            setting(t, "Version", Some("Mac app".into()), Some(muted(t, env!("CARGO_PKG_VERSION")))),
            setting(t, "What it does", Some("Checks what AI assistants say about your business and compares it with the facts you approve.".into()), None),
        ],
    )
}

/// Check or install an app update — formerly on the sidebar account menu.
fn update_row(s: &App, t: &Theme) -> El {
    use crate::update::{Update, current};
    let spin = || ico(&icons::LOADER, 14.0, t.muted_foreground).looping(rune::LoopSpec::rotation(1.0));
    let (lead, text_, note, busy) = match &s.update {
        Update::Available(r) => (ico(&icons::DOWNLOAD, 14.0, t.primary_ink), format!("Update to {}", r.version), Some("Restarts the app".to_string()), false),
        Update::Installing(v) => (spin(), format!("Installing {v}…"), None, true),
        Update::Checking => (spin(), "Checking for updates…".to_string(), None, true),
        Update::Failed(_) => (ico(&icons::TRIANGLE_ALERT, 14.0, t.wrong), "Update failed, try again".to_string(), None, false),
        Update::UpToDate => (ico(&icons::CHECK, 14.0, t.muted_foreground), "Up to date".to_string(), Some("Check again".to_string()), false),
        Update::Unknown => (ico(&icons::DOWNLOAD, 14.0, t.muted_foreground), "Check for updates".to_string(), None, false),
    };
    let available = matches!(s.update, Update::Available(_));
    let mut r = row()
        .key("settings-app-update")
        .w_full()
        .min_h(32.0)
        .px(8.0)
        .py(6.0)
        .gap(8.0)
        .radius(6.0)
        .center_y()
        .role("button")
        .label(text_.clone())
        .disabled(busy)
        .focusable(!busy)
        .cursor(if busy { Cursor::Default } else { Cursor::Pointer })
        .hover(t.sidebar_accent)
        .child(lead)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label(text_, type_::SM, t.foreground).truncate())
                .children((!matches!(s.update, Update::UpToDate)).then(|| {
                    label(
                        format!("OpenRecord {}{}", current(), note.map(|n| format!(", {}", n.to_lowercase())).unwrap_or_default()),
                        type_::XS11,
                        t.muted_foreground,
                    )
                    .truncate()
                })),
        );
    if available {
        r = r.fill(t.primary_ink.alpha(0.08));
    }
    if busy {
        return r;
    }
    r.on_press(|s: &mut App| match s.update {
        Update::Available(_) => s.install_update(),
        _ => s.check_update(),
    })
}
