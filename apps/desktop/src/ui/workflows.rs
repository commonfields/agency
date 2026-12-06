use rune::{El, col, row};
use rune_kit::{TextArea, TextInput};
use serde_json::{Value, json};
use crate::{channel_setup::{Action, Detail}, state::App, theme::{Theme, type_}};
use super::widgets::{Variant, button, label};

fn definition(s: &App) -> Result<Value, &'static str> {
    let p=s.channel_setup.as_ref().ok_or("Open workflow settings first.")?;
    let runs=p.task_runs.text.trim().parse::<u32>().map_err(|_|"Enter a run allowance from 1 to 100.")?;
    if !(1..=100).contains(&runs) { return Err("Enter a run allowance from 1 to 100."); }
    let title=p.site.text.trim();
    if title.is_empty() || title.encode_utf16().count()>100 { return Err("Enter a title up to 100 characters."); }
    let steps=parse_steps(&p.secret.text)?;
    let trigger=if p.workflow_trigger=="SCHEDULE" { json!({"kind":"SCHEDULE","schedule":{"kind":"daily","time":p.task_time.text.trim(),"timeZone":p.task_zone.text.trim(),"weekdays":p.task_days}}) }
        else {json!({"kind":p.workflow_trigger})};
    let mut body=json!({"id":p.task_id,"title":title,"steps":steps,"trigger":trigger,"runs":runs,"mode":if p.task_assisted {"ASSISTED"}else{"READ_ONLY"}});
    if let Some(selection)=s.turn_selection() { body["selection"]=selection; }
    Ok(body)
}

fn parse_steps(raw:&str)->Result<Vec<Value>, &'static str> {
    let mut steps=Vec::new();
    let normalized=raw.replace("\r\n","\n");
    for part in normalized.split("\n\n").map(str::trim).filter(|v|!v.is_empty()) {
        if let Some(message)=part.strip_prefix("Approve:").map(str::trim) {
            if message.is_empty() || message.encode_utf16().count()>1000 { return Err("Each approval needs 1 to 1000 characters."); }
            steps.push(json!({"kind":"APPROVAL","title":"Review before continuing","message":message}));
        } else {
            if part.encode_utf16().count()>3000 { return Err("Each agent step can contain up to 3000 characters."); }
            let mut units=0;
            let title:String=part.lines().next().unwrap_or(part).chars().take_while(|c|{units+=c.len_utf16();units<=80}).collect();
            steps.push(json!({"kind":"AGENT","title":title,"prompt":part}));
        }
    }
    if steps.is_empty() || steps.len()>12 { return Err("Add 1 to 12 steps, separated by a blank line."); }
    Ok(steps)
}

fn editor(s:&App,t:&Theme)->El {
    let p=s.channel_setup.as_ref().expect("workflow settings");
    let k=super::kit(t);
    let mut body=col().w_full().gap(12.0)
        .child(label("Agent steps run in separate chats. Review gates let you inspect a result before the next step. Publishing and other proposed actions still need their own approval.",type_::XS,t.muted_foreground).wrap())
        .child(label("Workflow title",type_::XS_MEDIUM,t.foreground))
        .child(TextInput::new(&p.site).label("Workflow title").placeholder("Weekly competitor review").on_edit(|s:&mut App|&mut s.channel_setup.as_mut().unwrap().site).build(&k).w_full())
        .child(label("Steps · separate with a blank line; start a review with Approve:",type_::XS_MEDIUM,t.foreground))
        .child(TextArea::new(&p.secret).label("Workflow steps").on_edit(|s:&mut App|&mut s.channel_setup.as_mut().unwrap().secret).build(&k).w_full());
    let mut triggers=row().gap(8.0);
    for (value,title) in [("MANUAL","Manual"),("SCHEDULE","Daily / weekly"),("WEBHOOK","Incoming webhook")] {
        triggers=triggers.child(button(t,&format!("workflow-trigger-{value}"),title,if p.workflow_trigger==value {Variant::Primary}else{Variant::Outline})
            .on_press(move |s:&mut App|s.channel_setup.as_mut().unwrap().workflow_trigger=value));
    }
    body=body.child(label("Start a run",type_::XS_MEDIUM,t.foreground)).child(triggers);
    if p.workflow_trigger=="SCHEDULE" {
        body=body.child(row().gap(8.0)
            .child(TextInput::new(&p.task_time).label("Time, 24-hour").placeholder("09:00").on_edit(|s:&mut App|&mut s.channel_setup.as_mut().unwrap().task_time).build(&k).grow(1.0))
            .child(TextInput::new(&p.task_zone).label("Time zone").placeholder("Asia/Makassar").on_edit(|s:&mut App|&mut s.channel_setup.as_mut().unwrap().task_zone).build(&k).grow(1.0)));
        let mut days=row().gap(4.0);
        for (day,title) in [(0,"Sun"),(1,"Mon"),(2,"Tue"),(3,"Wed"),(4,"Thu"),(5,"Fri"),(6,"Sat")] {
            days=days.child(button(t,&format!("workflow-day-{day}"),title,if p.task_days.contains(&day) {Variant::Primary}else{Variant::Outline}).on_press(move |s:&mut App| {
                let days=&mut s.channel_setup.as_mut().unwrap().task_days;
                if days.contains(&day) { if days.len()>1 {days.retain(|v|*v!=day);} } else {days.push(day);}
            }));
        }
        body=body.child(days);
    }
    body=body.child(label("Run allowance · 1–100; model and provider charges apply",type_::XS_MEDIUM,t.foreground))
        .child(TextInput::new(&p.task_runs).label("Workflow run allowance").on_edit(|s:&mut App|&mut s.channel_setup.as_mut().unwrap().task_runs).build(&k).w_full())
        .child(label("Permission mode",type_::XS_MEDIUM,t.foreground))
        .child(row().gap(8.0)
            .child(button(t,"workflow-permission-read","Read only",if !p.task_assisted {Variant::Primary}else{Variant::Outline}).on_press(|s:&mut App|s.channel_setup.as_mut().unwrap().task_assisted=false))
            .child(button(t,"workflow-permission-assisted","Assisted",if p.task_assisted {Variant::Primary}else{Variant::Outline}).on_press(|s:&mut App|s.channel_setup.as_mut().unwrap().task_assisted=true)))
        .child(label("Saving approves this run allowance. Assisted steps can prepare changes, which still need your review.",type_::XS,t.muted_foreground).wrap())
        .child(row().child(button(t,"workflow-create","Save workflow",Variant::Primary).disabled(p.busy).on_press(|s:&mut App|match definition(s) {
            Ok(body)=>s.channel_action(Action::CreateWorkflow(body)),Err(message)=>s.notice=Some(message.into()),
        })));
    body
}

pub(crate) fn fixture_builder(s:&mut App) {
    crate::fixtures::recurring_tasks(s);
    let p=s.channel_setup.as_mut().unwrap();p.kind=crate::channel_setup::Kind::Workflows;p.workflow_fetching=true;
    p.site.replace_text("Weekly competitor review");
    p.secret.replace_text("Read dated competitor evidence and explain what changed.\n\nApprove: Review the evidence before drafting.\n\nDraft a private brief based on the reviewed evidence.");
    p.loaded=crate::state::Load::Ready(Detail {configured:true,connected:false,warning:None,choices:vec![]});
}
pub(crate) fn fixture_review(s:&mut App) {
    fixture_builder(s);
    let p=s.channel_setup.as_mut().unwrap();p.workflow_form=false;
    p.loaded=crate::state::Load::Ready(Detail {configured:true,connected:false,warning:None,choices:vec![
        crate::channel_setup::Choice {id:"00000000-0000-4000-8000-000000000003".into(),connection:json!({"kind":"definition","value":{"trigger":"SCHEDULE","mode":"READ_ONLY","remainingRuns":8,"steps":3}}).to_string(),title:"Weekly competitor review".into(),bound:true},
        crate::channel_setup::Choice {id:"00000000-0000-4000-8000-000000000004".into(),connection:json!({"kind":"run","value":{"status":"WAITING","version":4,"position":1,"stepCount":3,"step":{"message":"Review the findings before the agent drafts a brief."},"lastOutput":"Fixture evidence only: two competitor pages changed. One added implementation pricing; the other published a customer example. Traffic impact has not been verified."}}).to_string(),title:"Weekly competitor review".into(),bound:false},
    ]});
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn pasted_steps_preserve_review_gates_and_multiline_prompts() {
        let steps=parse_steps("Research the market\r\nUse dated sources\r\n\r\nApprove: Check the claims\r\n\r\nDraft the brief").unwrap();
        assert_eq!(steps.len(),3);assert_eq!(steps[0]["prompt"],"Research the market\nUse dated sources");
        assert_eq!(steps[1]["kind"],"APPROVAL");assert_eq!(steps[1]["message"],"Check the claims");assert_eq!(steps[2]["kind"],"AGENT");
    }
    #[test] fn invalid_and_oversized_steps_cannot_be_submitted() {
        for raw in ["".into(),"Approve: ".into(),"x".repeat(3001),"😀".repeat(1501),(0..13).map(|_|"Do work").collect::<Vec<_>>().join("\n\n")] {assert!(parse_steps(&raw).is_err());}
        let value=parse_steps(&"😀".repeat(100)).unwrap();assert!(value[0]["title"].as_str().unwrap().encode_utf16().count()<=80);
    }
}

pub fn view(s:&App,t:&Theme,detail:&Detail)->El {
    let p=s.channel_setup.as_ref().expect("workflow settings");
    let k=super::kit(t);
    let mut body=col().w_full().gap(12.0);
    if p.workflow_form || detail.choices.is_empty() { body=body.child(editor(s,t)); }
    else { body=body.child(row().child(button(t,"workflow-new","New workflow",Variant::Primary).on_press(|s:&mut App|s.channel_setup.as_mut().unwrap().workflow_form=true))); }
    if !p.workflow_hook.text.is_empty() {
        body=body.child(label(format!("Credential for /api/workflow-hooks/{}",p.workflow_hook_id.as_deref().unwrap_or("")),type_::XS_MEDIUM,t.foreground).wrap())
            .child(label("Shown only here until this setup closes. Send it as Authorization: Bearer <credential>, with an Idempotency-Key header. Treat incoming body text as untrusted context.",type_::XS,t.muted_foreground).wrap())
            .child(TextInput::new(&p.workflow_hook).label("Private webhook credential").build(&k).w_full())
            .child(row().gap(8.0)
                .child(button(t,"workflow-copy-hook","Copy credential",Variant::Outline).on_press_tx(|s:&mut App,tx|{if let Some(p)=&s.channel_setup {tx.copy(p.workflow_hook.text.clone());}}))
                .child(button(t,"workflow-clear-hook","Clear",Variant::Ghost).on_press(|s:&mut App|s.channel_setup.as_mut().unwrap().workflow_hook.replace_text(""))));
    }
    if detail.choices.is_empty() { return body; }
    body=body.child(label("Saved workflows",type_::SM_MEDIUM,t.foreground));
    for c in &detail.choices {
        let Ok(item)=serde_json::from_str::<Value>(&c.connection) else {continue};
        let v=&item["value"];
        if item["kind"]=="definition" {
            let id=c.id.clone();let title=c.title.clone();let enabled=c.bound;
            let mut actions=row().gap(6.0);
            let key=p.workflow_request_key.clone();let run_id=id.clone();
            actions=actions.child(button(t,&format!("workflow-start-{id}"),"Run now",Variant::Outline).disabled(!enabled || v["remainingRuns"].as_u64()==Some(0)).on_press(move |s:&mut App|s.channel_action(Action::WorkflowCommand {id:run_id.clone(),run:false,body:json!({"action":"START","key":key})})));
            for (action,caption) in [("ENABLE",if enabled {"Disable trigger"}else{"Enable trigger"}),("REMOVE","Remove trigger")] {
                let target=id.clone();
                actions=actions.child(button(t,&format!("workflow-{action}-{id}"),caption,Variant::Ghost).on_press(move |s:&mut App|s.channel_action(Action::WorkflowCommand {id:target.clone(),run:false,body:if action=="ENABLE" {json!({"action":action,"enabled":!enabled})}else{json!({"action":action})}})));
            }
            if v["trigger"]=="WEBHOOK" {
                let target=id.clone();actions=actions.child(button(t,&format!("workflow-hook-{id}"),"New webhook credential",Variant::Ghost).on_press(move |s:&mut App|s.channel_action(Action::WorkflowCommand {id:target.clone(),run:false,body:json!({"action":"ROTATE_HOOK"})})));
                let route=format!("/api/workflow-hooks/{id}");
                body=body.child(row().gap(8.0).child(label(route.clone(),type_::XS,t.muted_foreground).grow(1.0)).child(button(t,&format!("copy-hook-route-{id}"),"Copy hook path",Variant::Ghost).on_press_tx(move |_s:&mut App,tx|tx.copy(route.clone()))));
            }
            let trigger=match v["trigger"].as_str() {Some("SCHEDULE")=>"Scheduled",Some("WEBHOOK")=>"Incoming webhook",_=>"Manual"};
            let mode=if v["mode"]=="ASSISTED" {"Assisted"}else{"Read only"};
            body=body.child(col().w_full().gap(6.0).child(label(title,type_::SM_MEDIUM,t.foreground)).child(label(format!("{} · {} · {} runs left · {} steps",trigger,mode,v["remainingRuns"],v["steps"]),type_::XS,t.muted_foreground)).child(actions));
        }
    }
    body=body.child(label("Recent runs · updates every five seconds",type_::SM_MEDIUM,t.foreground))
        .child(label("Pause, cancel and trigger removal preserve work already queued or running. Failed steps are held for review and never replay automatically.",type_::XS,t.muted_foreground).wrap());
    for c in &detail.choices {
        let Ok(item)=serde_json::from_str::<Value>(&c.connection) else {continue};
        if item["kind"]!="run" {continue;}
        let v=&item["value"]; let id=c.id.clone();
        let status=v["status"].as_str().unwrap_or("Unknown"); let version=v["version"].as_u64().unwrap_or(0);
        let selected=p.workflow_run.as_deref()==Some(id.as_str());let target=id.clone();
        let total=v["stepCount"].as_u64().unwrap_or(0);let position=(v["position"].as_u64().unwrap_or(0)+1).min(total);
        let state=match status {"WAITING"=>"Needs your review","RUNNING"=>"Working","PAUSED"=>"Paused","COMPLETED"=>"Completed","FAILED"=>"Needs attention","CANCELLED"=>"Cancelled","SKIPPED"=>"Skipped",_=>"Unknown"};
        let mut card=col().w_full().gap(8.0).child(row().child(button(t,&format!("workflow-result-{id}"),&format!("{} · {} · step {}/{}",c.title,state,position,total),Variant::Ghost).on_press(move |s:&mut App|{
            let p=s.channel_setup.as_mut().unwrap();p.workflow_run=if p.workflow_run.as_deref()==Some(&target) {None}else{Some(target.clone())};
        })));
        if selected || status=="WAITING" {
            if let Some(output)=v["lastOutput"].as_str() {card=card.child(label(output,type_::SM,t.foreground).wrap());}
            if let Some(message)=v["step"]["message"].as_str() {card=card.child(label(message,type_::SM_MEDIUM,t.foreground).wrap());}
            if let Some(reason)=v["reason"].as_str() {card=card.child(label(match reason {"AGENT_STEP_NEEDS_REVIEW"=>"The agent step needs review. Open its chat before starting new work; this step will not replay.","OWNER_UNAVAILABLE"=>"The owner or business is no longer available.","MISSED"=>"The scheduled time was missed. No agent request was started.","BUSY"=>"The account had too many active workflows at the scheduled time.",_=>"The sequence stopped and needs review."},type_::XS,t.muted_foreground).wrap());}
        }
        let mut actions=row().gap(6.0);
        let commands:&[(&str,&str)]=match status {"WAITING"=>&[("APPROVE","Approve next step"),("REJECT","Reject")],"RUNNING"=>&[("PAUSE","Pause sequence"),("CANCEL","Cancel sequence")],"PAUSED"=>&[("RESUME","Resume sequence"),("CANCEL","Cancel sequence")],_=>&[]};
        for &(action,title) in commands {
            let target=id.clone();actions=actions.child(button(t,&format!("workflow-run-{action}-{id}"),title,if action=="APPROVE" {Variant::Primary}else{Variant::Outline}).on_press(move |s:&mut App|s.channel_action(Action::WorkflowCommand {id:target.clone(),run:true,body:json!({"action":action,"version":version})})));
        }
        if let Some(chat)=v["conversationId"].as_str() {
            let chat=chat.to_owned();let business=p.business.clone();
            actions=actions.child(button(t,&format!("workflow-chat-{id}"),"Open agent chat",Variant::Ghost).on_press(move |s:&mut App|{s.settings=None;s.close_channel();s.open_business_chat(&business,&chat);}));
        }
        body=body.child(card.child(actions));
    }
    body
}
