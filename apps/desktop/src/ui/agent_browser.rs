use super::widgets::{button, label, Variant};
use crate::{
    agent_browser::remote_point,
    state::App,
    theme::{type_, Theme},
};
use rune::{col, el, row, Cursor, El, ScrollSpec};
use rune_kit::{Kit, TextInput};
use serde_json::json;

pub fn view(s: &App, t: &Theme, k: &Kit) -> El {
    let b = &s.agent_browser;
    if s.general || s.active.is_none() {
        return col().padding(20.0).child(
            label(
                "Choose a business to open its agent browser.",
                type_::SM,
                t.muted_foreground,
            )
            .wrap(),
        );
    }
    if b.business.as_deref() != s.active.as_deref() {
        return col().padding(20.0).child(label(
            "Loading this business’s browser…",
            type_::SM,
            t.muted_foreground,
        ));
    }
    let busy = b.sending;
    let mut content=col().w_full().gap(12.0).padding(16.0)
  .child(label("Agent browser",type_::SM_MEDIUM,t.foreground))
  .child(label("The agent reads public pages here. Actions that can change a page wait for your approval. Take control to interact yourself. Your sign-ins stay in your private browser profile.",type_::XS,t.muted_foreground).wrap())
  .child(label("Open a public website",type_::XS_MEDIUM,t.foreground))
  .child(row().w_full().gap(8.0).child(TextInput::new(&b.address).label("Website address").placeholder("https://example.com").on_edit(|s:&mut App|&mut s.agent_browser.address).build(k).grow(1.0))
   .child(button(t,"agent-browser-open","Open",Variant::Outline).disabled(busy||b.address.text.trim().is_empty()).on_press(|s:&mut App|s.send_browser_command(json!({"kind":"OPEN","url":s.agent_browser.address.text.trim()})))))
  .child(row().child(button(t,"agent-browser-refresh","Refresh",Variant::Ghost).disabled(busy).on_press(|s:&mut App|s.refresh_agent_browser())));
    if let Some(error) = &b.error {
        content = content.child(
            label(error.clone(), type_::XS, t.wrong)
                .wrap()
                .role("alert"),
        );
    }
    if let Some(state) = &b.state {
        if state.tabs.is_empty() {
            content = content.child(
                label(
                    "No page is open. Open a website above, or ask the agent to inspect a page.",
                    type_::SM,
                    t.muted_foreground,
                )
                .wrap(),
            );
        }
        for tab in &state.tabs {
            let id = tab.tab_id.clone();
            let selected = b.selected.as_deref() == Some(id.as_str());
            let title = if tab.title.is_empty() {
                crate::logos::host(&tab.url).unwrap_or_else(|| "Page".into())
            } else {
                tab.title.clone()
            };
            content = content.child(
                button(
                    t,
                    &format!("agent-page-{id}"),
                    &title,
                    if selected {
                        Variant::Outline
                    } else {
                        Variant::Ghost
                    },
                )
                .disabled(busy)
                .on_press(move |s: &mut App| {
                    s.agent_browser.pending = None;
                    s.agent_browser.selected = Some(id.clone());
                    s.agent_browser.picture = None;
                    s.refresh_agent_browser();
                }),
            );
        }
        if let Some(tab) = state
            .tabs
            .iter()
            .find(|tab| Some(tab.tab_id.as_str()) == b.selected.as_deref())
        {
            let session = tab.session_id.clone();
            let id = tab.tab_id.clone();
            let owner = if tab.owner == "person" {
                "agent"
            } else {
                "person"
            };
            let own = tab.owner == "person";
            let close_session = session.clone();
            let close_id = id.clone();
            content=content.child(row().w_full().gap(8.0)
    .child(label(if own{"You control this page"}else{"Agent control · actions require approval"},type_::XS,t.muted_foreground).grow(1.0).wrap())
    .child(button(t,"browser-control",if own{"Hand back"}else{"Take control"},Variant::Outline).disabled(busy).on_press(move |s:&mut App|s.send_browser_command(json!({"kind":"CONTROL","sessionId":session,"tabId":id,"owner":owner}))))
    .child(button(t,"browser-close-page","Close page",Variant::Ghost).disabled(busy).on_press(move |s:&mut App|s.send_browser_command(json!({"kind":"CLOSE","sessionId":close_session,"tabId":close_id})))));
            if own {
                content=content.child(row().gap(8.0).child(button(t,"browser-import-signin","Import browser sign-in",Variant::Outline).disabled(busy||tab.dialog.is_some()||state.tabs.len()!=1||!tab.url.starts_with("https://")).on_press(|s:&mut App|s.show_browser_import())));
                if state.tabs.len()!=1 {content=content.child(label("Close the other Agent browser pages before importing a sign-in, so older page actions cannot use the new identity.",type_::XS,t.muted_foreground).wrap());}
                if let Some(profiles)=&b.import_profiles {
                    let host=url::Url::parse(&tab.url).ok().and_then(|u|u.host_str().map(str::to_string)).unwrap_or_default();
                    let destination=if s.net.live(){url::Url::parse(&crate::state::api_base()).ok().map(|u|u.origin().ascii_serialization()).unwrap_or_else(||"the configured server".into())}else{"the configured OpenRecord server".into()};
                    content=content.child(label(format!("Destination: {destination}. Close the source browser. Choose a profile to copy cookies for {host} into this business’s private browser on your OpenRecord server. The agent can use the sign-in after you hand control back. Keychain may ask for permission. Other sites, container and partitioned cookies are excluded. Safari import is unavailable. Some sites still require signing in again."),type_::XS,t.muted_foreground).wrap());
                    for (i,profile) in profiles.iter().enumerate(){let profile=profile.clone();content=content.child(row().child(button(t,&format!("browser-import-profile-{i}"),&profile.label,Variant::Outline).disabled(busy).on_press(move|s:&mut App|s.import_browser_profile(profile.clone()))));}
                    if profiles.is_empty(){content=content.child(label("No supported Chrome, Edge, Brave or Firefox profiles found. You can sign in directly in this private browser. Safari import is not available.",type_::XS,t.muted_foreground).wrap());}
                    content=content.child(row().child(button(t,"cancel-browser-import","Cancel import",Variant::Ghost).on_press(|s:&mut App|s.agent_browser.import_profiles=None)));
                }
            }
            if let Some(dialog) = &tab.dialog {
                let session = tab.session_id.clone();
                let id = tab.tab_id.clone();
                let no_session = session.clone();
                let no_id = id.clone();
                content = content.child(
                    label(
                        format!("{}: {}", dialog.kind, dialog.message),
                        type_::SM,
                        t.foreground,
                    )
                    .wrap(),
                );
                if own {
                    content=content.child(row().gap(8.0)
     .child(button(t,"browser-dialog-accept","Accept dialog",Variant::Outline).disabled(busy).on_press(move|s:&mut App|{let text=s.agent_browser.private_input.text.clone();s.agent_browser.private_input.replace_text("");s.send_browser_command(json!({"kind":"DIALOG","sessionId":session,"tabId":id,"accept":true,"promptText":text}));}))
     .child(button(t,"browser-dialog-dismiss","Dismiss dialog",Variant::Outline).disabled(busy).on_press(move|s:&mut App|s.send_browser_command(json!({"kind":"DIALOG","sessionId":no_session,"tabId":no_id,"accept":false})))));
                }
            }
            if let Some(picture) = &b.picture {
                if picture.at.elapsed().as_secs() > 4 {
                    content=content.child(label("The image is from the last update. Refresh before acting if the connection is slow.",type_::XS,t.partial).wrap());
                }
                if let Some(pixels) = picture.image.pixels() {
                    let viewport = picture.info.viewport;
                    content = content.child(
                        el().key("agent-browser-frame")
                            .w_full()
                            .h(360.0)
                            .fill(t.accent)
                            .radius(8.0)
                            .clip_rounded(8.0)
                            .pixels_fit(pixels, rune::SurfaceFit::Fit)
                            .cursor(if own {
                                Cursor::Pointer
                            } else {
                                Cursor::Default
                            })
                            .on_drag(move |s: &mut App, d: &mut rune::Drag, _tx: &mut rune::Tx| {
                                if own
                                    && d.phase == rune::Phase::Up
                                    && !d.cancelled()
                                    && d.dx.abs() < 4.0
                                    && d.dy.abs() < 4.0
                                {
                                    if let Some((x, y)) = remote_point(d.x, d.y, d.w, d.h, viewport)
                                    {
                                        s.browser_input(json!({"kind":"click","x":x,"y":y}));
                                    }
                                }
                            }),
                    );
                }
            }
            if own {
                let input_busy = busy || tab.dialog.is_some();
                let prompt = tab
                    .dialog
                    .as_ref()
                    .is_some_and(|dialog| dialog.kind == "prompt");
                content = content
                    .child(label(
                        if prompt {
                            "Reply to the prompt, then accept the dialog (kept private)"
                        } else {
                            "Type into the focused field (kept private)"
                        },
                        type_::XS_MEDIUM,
                        t.foreground,
                    ))
                    .child(
                        TextInput::new(&b.private_input)
                            .label("Private browser input")
                            .placeholder(if prompt {
                                "Enter the prompt reply"
                            } else {
                                "Click a field in the page, then type here"
                            })
                            .on_edit(|s: &mut App| &mut s.agent_browser.private_input)
                            .build(k)
                            .w_full(),
                    )
                    .child(
                        row()
                            .gap(8.0)
                            .child(
                                button(t, "browser-type", "Type", Variant::Outline)
                                    .disabled(input_busy || b.private_input.text.is_empty())
                                    .on_press(|s: &mut App| s.browser_type_private()),
                            )
                            .child(
                                button(t, "browser-enter", "Enter", Variant::Outline)
                                    .disabled(input_busy)
                                    .on_press(|s: &mut App| {
                                        s.browser_input(json!({"kind":"key","key":"Enter"}))
                                    }),
                            )
                            .child(
                                button(t, "browser-tab-key", "Tab", Variant::Outline)
                                    .disabled(input_busy)
                                    .on_press(|s: &mut App| {
                                        s.browser_input(json!({"kind":"key","key":"Tab"}))
                                    }),
                            )
                            .child(
                                button(t, "browser-scroll-up", "↑", Variant::Ghost)
                                    .help("Scroll up")
                                    .disabled(input_busy)
                                    .on_press(|s: &mut App| {
                                        s.browser_input(json!({"kind":"scroll","dy":-500}))
                                    }),
                            )
                            .child(
                                button(t, "browser-scroll-down", "↓", Variant::Ghost)
                                    .help("Scroll down")
                                    .disabled(input_busy)
                                    .on_press(|s: &mut App| {
                                        s.browser_input(json!({"kind":"scroll","dy":500}))
                                    }),
                            ),
                    );
            }
        }
        if !state.recordings.is_empty() {
            content = content.child(label(
                "Private recordings · available for 24 hours",
                type_::SM_MEDIUM,
                t.foreground,
            ));
        }
        for recording in &state.recordings {
            let id = recording.id.clone();
            let remove = id.clone();
            let removing = b.remove_recording.as_deref() == Some(remove.as_str());
            content = content.child(
                row()
                    .gap(8.0)
                    .w_full()
                    .child(
                        label(
                            format!(
                                "{} seconds · {:.1} MB",
                                recording.duration_ms / 1000,
                                recording.size_bytes as f64 / 1_000_000.0
                            ),
                            type_::XS,
                            t.muted_foreground,
                        )
                        .grow(1.0),
                    )
                    .child(
                        button(
                            t,
                            &format!("save-recording-{id}"),
                            "Save video",
                            Variant::Outline,
                        )
                        .on_press_tx(move |s: &mut App, tx| {
                            s.save_browser_recording(id.clone(), tx)
                        }),
                    )
                    .child(
                        button(
                            t,
                            &format!("remove-recording-{remove}"),
                            if removing { "Confirm remove" } else { "Remove" },
                            Variant::Ghost,
                        )
                        .disabled(busy)
                        .on_press(move |s: &mut App| {
                            if s.agent_browser.remove_recording.as_deref() == Some(remove.as_str())
                            {
                                s.agent_browser.remove_recording = None;
                                s.send_browser_command(
                                    json!({"kind":"REMOVE_RECORDING","recordingId":remove}),
                                );
                            } else {
                                s.agent_browser.remove_recording = Some(remove.clone());
                            }
                        }),
                    ),
            );
        }
        if !state.actions.is_empty() {
            content = content.child(label("Browser actions", type_::SM_MEDIUM, t.foreground));
        }
        for action in &state.actions {
            let request = action
                .input
                .as_ref()
                .and_then(|v| serde_json::to_string_pretty(v).ok())
                .unwrap_or_else(|| "This request is no longer readable.".into());
            let mut card = col()
                .w_full()
                .padding(12.0)
                .gap(8.0)
                .radius(8.0)
                .border(1.0, t.border)
                .child(label(
                    action
                        .name
                        .clone()
                        .unwrap_or_else(|| "Browser action".into()),
                    type_::SM_MEDIUM,
                    t.foreground,
                ))
                .child(label(
                    format!("Status: {}", action.status),
                    type_::XS,
                    t.muted_foreground,
                ));
            if let Some(url) = &action.url {
                card = card.child(label(
                    crate::logos::host(url).unwrap_or_else(|| "Page".into()),
                    type_::XS,
                    t.muted_foreground,
                ));
            }
            card = card.child(label(request, type_::XS, t.foreground).wrap());
            if action.status == "PENDING" {
                let agent_control = state.tabs.iter().any(|tab| {
                    Some(tab.tab_id.as_str()) == action.tab_id.as_deref() && tab.owner == "agent"
                });
                if action.can_continue {
                    let id = action.id.clone();
                    let hash = action.hash.clone();
                    card=card.child(label(format!("After the browser attempt returns, continue in “{}” using its model. This starts another agent turn; normal model usage applies.",action.continuation_title.as_deref().unwrap_or("the originating chat")),type_::XS,t.muted_foreground).wrap())
                        .child(row().child(button(t,&format!("approve-continue-{id}"),"Approve and continue chat",Variant::Primary).disabled(busy||!action.available||!agent_control).on_press(move|s:&mut App|s.send_browser_command(json!({"kind":"APPROVE","actionId":id,"hash":hash,"continueChat":true})))));
                }
                let id = action.id.clone();
                let hash = action.hash.clone();
                let decline_id = id.clone();
                let decline_hash = hash.clone();
                card=card.child(label("Approval runs exactly this action once. It may send a form or change the site. Changed pages and expired requests require a fresh proposal. Hand the page back before approving.",type_::XS,t.muted_foreground).wrap())
     .child(row().gap(8.0)
      .child(button(t,&format!("browser-approve-{id}"),if action.can_continue {"Approve only"}else{"Approve action"},if action.can_continue {Variant::Outline}else{Variant::Primary}).disabled(busy||!action.available||!agent_control).on_press(move |s:&mut App|s.send_browser_command(json!({"kind":"APPROVE","actionId":id,"hash":hash}))))
      .child(button(t,&format!("browser-dismiss-{decline_id}"),"Dismiss",Variant::Outline).disabled(busy).on_press(move |s:&mut App|s.send_browser_command(json!({"kind":"DISMISS","actionId":decline_id,"hash":decline_hash})))));
            }
            if let Some(status) = &action.continuation_status {
                let message = match status.as_str() {
                    "WAITING" => {
                        "Waiting to add a continuation to the originating chat. You can cancel it."
                    }
                    "QUEUED" => {
                        "Continuation sent to the originating chat’s queue. Open that chat to manage its work."
                    }
                    "CANCELLED" => "Chat continuation cancelled.",
                    "SKIPPED" => match action.continuation_reason.as_deref() {
                        Some("EXPIRED") => {
                            "Chat was not resumed because this continuation expired."
                        }
                        Some("REQUEST_UNREADABLE") => {
                            "The saved request could not be verified. Continue manually in the originating chat."
                        }
                        _ => {
                            "The originating chat or request changed. Review it before continuing."
                        }
                    },
                    _ => "Review the originating chat before continuing.",
                };
                card = card.child(label(message, type_::XS, t.muted_foreground).wrap());
                if status == "WAITING" {
                    let id = action.id.clone();
                    card = card.child(
                        row().child(
                            button(
                                t,
                                &format!("cancel-browser-continuation-{id}"),
                                "Cancel chat continuation",
                                Variant::Outline,
                            )
                            .disabled(busy)
                            .on_press(move |s: &mut App| {
                                s.send_browser_command(
                                    json!({"kind":"CANCEL_CONTINUATION","actionId":id}),
                                )
                            }),
                        ),
                    );
                }
            }
            if let Some(id) = &action.source_conversation_id {
                let id = id.clone();
                let business = b.business.clone();
                card = card.child(
                    row().child(
                        button(
                            t,
                            &format!("open-browser-source-{id}"),
                            "Open originating chat",
                            Variant::Ghost,
                        )
                        .on_press(move |s: &mut App| {
                            if s.active.as_ref() == business.as_ref() {
                                s.open_session(&id);
                            }
                        }),
                    ),
                );
            }
            content = content.child(card);
        }
    }
    col()
        .key("agent-browser-panel")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(content)
}
