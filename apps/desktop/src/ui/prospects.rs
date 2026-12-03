use rune::{El,TextEdit,col,row};
use serde_json::json;
use crate::{state::{App,Load},theme::{Theme,type_},prospects::Workspace};
use super::widgets::{button,label,field_input,Variant,skeleton,page_header};

fn field(t:&Theme,key:&str,title:&str,value:&TextEdit,edit:fn(&mut App)->&mut TextEdit)->El {
 col().grow(1.0).min_w(160.0).gap(5.0).child(label(title,type_::XS_MEDIUM,t.muted_foreground))
  .child(field_input(value,type_::SM,t).key(key.to_string()).w_full().label(title).min_h(if key=="outreach-body"{140.0}else{20.0}).on_edit(edit).padding(8.0).border(1.0,t.border).radius(6.0))
}
fn action(t:&Theme,key:&str,title:&str,op:&str,body:serde_json::Value,busy:bool)->El {
 let op=op.to_string();button(t,key,title,Variant::Outline).disabled(busy).on_press(move|s:&mut App|s.prospect_action(&op,body.clone()))
}
pub fn view(s:&App,t:&Theme)->El {
 let v=&s.prospects;
 let mut tabs=row().gap(8.0);
 for (i,name) in ["Prospect lists","Monitoring","Outreach"].iter().enumerate(){tabs=tabs.child(button(t,&format!("prospect-tab-{i}"),name,if v.tab==i{Variant::Outline}else{Variant::Ghost}).on_press(move|s:&mut App|s.prospects.tab=i));}
 let mut page=col().w_full().gap(18.0).child(row().w_full().justify_between().flex_wrap().child(page_header(t,"Prospects","Research businesses, keep the evidence, and review every message before it goes out."))
 .child(button(t,"prospects-refresh","Refresh",Variant::Ghost).on_press(App::refresh_prospects))).child(tabs);
 if let Some(error)=&v.error{page=page.child(label(error,type_::SM,t.wrong).wrap());}
 match &v.data {
  Load::Ready(data)=>page.child(match v.tab{1=>monitors(s,t,data),2=>outreach(s,t,data),_=>lists(s,t,data)}).child(label(&data.coverage,type_::XS,t.muted_foreground).wrap()),
  Load::Failed(error)=>page.child(label(error,type_::SM,t.wrong).wrap()),
  _=>page.child(skeleton(t,3)),
 }
}
fn lists(s:&App,t:&Theme,data:&Workspace)->El {
 let v=&s.prospects;
 let mut list_tabs=row().gap(8.0).flex_wrap();
 for l in &data.lists{let id=l.id.clone();list_tabs=list_tabs.child(button(t,&format!("prospect-list-{}",l.id),&format!("{} ({})",l.name,l.count),if v.list.as_deref()==Some(&l.id){Variant::Outline}else{Variant::Ghost}).on_press(move|s:&mut App|{s.prospects.list=Some(id.clone());s.prospects.offset=0;s.prospects.selected=None;s.refresh_prospects();}));}
 let mut page=col().w_full().gap(14.0).child(row().w_full().gap(10.0).items_end()
  .child(field(t,"prospect-list-name","New list name",&v.name,|s|&mut s.prospects.name))
  .child(action(t,"prospect-list-create","Create list","list",json!({"name":v.name.text.trim()}),v.busy))).child(list_tabs);
 let list=v.list.as_ref().or_else(||data.lists.first().map(|l|&l.id));
 if let Some(list)=list {
  page=page.child(button(t,"prospect-research","Find prospects with agent",Variant::Primary).on_press({let list=list.clone();move|s:&mut App|s.ask_agent(&format!("Read read_prospects, then help research prospects for list {list}. Establish the business category, location and fit criteria. Inspect local_business.plan and provider costs before paid searches. Run local_business.read search and import_prospects using the saved observation id. Preserve unknowns; do not infer contact permission."))}));
  if let Some(p)=v.selected.as_ref().and_then(|id|data.prospects.iter().find(|p|&p.id==id)) {
   page=page.child(button(t,"prospect-detail-back","← All prospects",Variant::Ghost).on_press(|s:&mut App|s.prospects.selected=None))
    .child(label(&p.name,type_::BASE_MEDIUM,t.foreground))
    .child(label(format!("{} · {} · {}",p.address.as_deref().unwrap_or("Address unavailable"),p.phone.as_deref().unwrap_or("Phone unavailable"),p.website.as_deref().unwrap_or("No listed website")),type_::SM,t.muted_foreground).wrap())
    .child(label(format!("Maps research · Observed {}",crate::format::date(&p.observed_at)),type_::XS,t.muted_foreground).wrap());
   let observation=p.observation_id.clone();page=page.child(button(t,"prospect-evidence","Ask agent to inspect evidence",Variant::Outline).on_press(move|s:&mut App|s.ask_agent(&format!("Read saved research observation {observation} using read_research_evidence. Explain the prospect evidence, source date, limitations and possible fit. Do not claim email verification or permission to contact."))));
   page=page.child(row().w_full().gap(12.0).child(field(t,"prospect-email","Contact email",&v.email,|s|&mut s.prospects.email)).child(field(t,"prospect-consent","Evidence of opt-in or contact note",&v.consent,|s|&mut s.prospects.consent)))
    .child(label(format!("Permission: {}. Public contact details do not establish opt-in.",state_name(&p.contact_state)),type_::SM,t.muted_foreground));
   let mut controls=row().gap(8.0).flex_wrap();
   for (state,title) in [("RESEARCH_ONLY","Save for research"),("OPTED_IN","Record confirmed opt-in"),("SUPPRESSED","Suppress email")] {
    controls=controls.child(action(t,&format!("prospect-contact-{state}"),title,"contact",json!({"prospectId":p.id,"email":v.email.text.trim(),"state":state,"note":v.consent.text.trim(),"revision":p.contact_revision}),v.busy));
   }
   page=page.child(controls).child(field(t,"prospect-notes","Notes",&v.notes,|s|&mut s.prospects.notes));
   let mut stages=row().gap(6.0).flex_wrap();
   for stage in ["NEW","RESEARCHING","READY","CONTACTED","REPLIED","WON","LOST"] { stages=stages.child(action(t,&format!("prospect-stage-{stage}"),state_name(stage),"stage",json!({"prospectId":p.id,"revision":p.revision,"stage":stage,"notes":v.notes.text}),v.busy)); }
   page=page.child(label(format!("Stage: {} · Recorded by your team; not proof of a sale.",state_name(&p.stage)),type_::SM,t.muted_foreground)).child(stages)
    .child(field(t,"outreach-subject","Email subject",&v.subject,|s|&mut s.prospects.subject))
    .child(field(t,"outreach-body","Exact email text",&v.body,|s|&mut s.prospects.body))
    .child(action(t,"outreach-prepare","Prepare for review","draft",json!({"prospectId":p.id,"subject":v.subject.text,"body":v.body.text}),v.busy));
   return page;
  }
  page=page.child(field(t,"prospect-search","Filter this page by name, address or stage",&v.search,|s|&mut s.prospects.search));
  let mut table=col().w_full().gap(0.0).child(row().w_full().gap(12.0).padding(10.0)
   .child(label("Business",type_::XS_MEDIUM,t.muted_foreground).w(220.0)).child(label("Website / address",type_::XS_MEDIUM,t.muted_foreground).grow(1.0))
   .child(label("Rating · reviews",type_::XS_MEDIUM,t.muted_foreground).w(130.0)).child(label("Stage / permission",type_::XS_MEDIUM,t.muted_foreground).w(160.0)));
  let q=v.search.text.to_lowercase();
  for p in data.prospects.iter().filter(|p|&p.list_id==list && format!("{} {} {}",p.name,p.address.as_deref().unwrap_or(""),p.stage).to_lowercase().contains(&q)) {
   let id=p.id.clone();let email=p.email.clone().unwrap_or_default();let notes=p.notes.clone();
   table=table.child(row().key(format!("prospect-row-{}",p.id)).w_full().gap(12.0).padding(10.0).border(1.0,t.border).items_start()
    .child(button(t,&format!("prospect-open-{}",p.id),&p.name,Variant::Ghost).w(220.0).on_press(move|s:&mut App|{s.prospects.selected=Some(id.clone());s.prospects.email=TextEdit::new(&email);s.prospects.notes=TextEdit::new(&notes);s.prospects.consent=TextEdit::new("");s.prospects.subject=TextEdit::new("");s.prospects.body=TextEdit::new("");}))
    .child(label(p.website.as_deref().or(p.address.as_deref()).unwrap_or("Unavailable"),type_::SM,t.muted_foreground).grow(1.0).wrap())
    .child(label(format!("{} · {}",p.rating.as_deref().unwrap_or("—"),p.review_count.map(|n|n.to_string()).unwrap_or("—".into())),type_::SM,t.foreground).w(130.0))
    .child(label(format!("{}\n{}",state_name(&p.stage),state_name(&p.contact_state)),type_::XS,t.muted_foreground).w(160.0)));
  }
  page=page.child(col().w_full().min_w(0.0).scroll_x().child(table.min_w(720.0))).child(row().w_full().gap(8.0)
   .child(button(t,"prospect-previous","Previous page",Variant::Outline).disabled(data.offset==0).on_press(|s:&mut App|{s.prospects.offset=s.prospects.offset.saturating_sub(100);s.refresh_prospects();}))
   .child(label(format!("{} shown · page {}",data.prospects.len(),data.offset/100+1),type_::XS,t.muted_foreground))
   .child(button(t,"prospect-next","Next page",Variant::Outline).disabled(data.next_offset.is_none()).on_press(|s:&mut App|{s.prospects.offset+=100;s.refresh_prospects();})));
 }else{page=page.child(label("Create a list, then ask the agent to search businesses and import its saved evidence.",type_::SM,t.muted_foreground).wrap());}
 page
}
fn monitors(s:&App,t:&Theme,data:&Workspace)->El {
 let v=&s.prospects;
 let mut page=col().w_full().gap(14.0).child(label("Daily searches use your connected Serper account. Review the exact category and location before enabling. Turning a monitor off stops future searches; a call already in flight may complete.",type_::SM,t.muted_foreground).wrap());
 if let Some(list)=v.list.as_ref().or_else(||data.lists.first().map(|l|&l.id)) {
  page=page.child(label(format!("Save results to {}",data.lists.iter().find(|l|&l.id==list).map(|l|l.name.as_str()).unwrap_or("selected list")),type_::SM_MEDIUM,t.foreground));
  page=page.child(field(t,"prospect-monitor-query","Maps query, including location",&v.query,|s|&mut s.prospects.query))
   .child(action(t,"prospect-monitor-create","Create disabled monitor","monitor",json!({"listId":list,"query":v.query.text.trim()}),v.busy));
 }
 for m in &data.monitors {page=page.child(col().w_full().padding(14.0).gap(8.0).radius(8.0).fill(t.accent)
  .child(label(&m.query,type_::SM_MEDIUM,t.foreground)).child(label(format!("{} · Last run: {} · Next {}",if m.enabled{"Enabled"}else{"Paused"},state_name(&m.last_status),crate::format::date(&m.next_run_at)),type_::XS,t.muted_foreground).wrap())
  .children(m.last_error.as_ref().map(|e|label(e,type_::SM,t.wrong)))
  .child(action(t,&format!("prospect-monitor-toggle-{}",m.id),if m.enabled{"Pause monitor"}else{"Enable daily paid search"},"toggle",json!({"id":m.id,"enabled":!m.enabled}),v.busy)));}
 page=page.child(label("Observed opportunity signals",type_::BASE_MEDIUM,t.foreground));
 for signal in &data.signals {let id=signal.observation_id.clone();page=page.child(row().w_full().gap(12.0).padding(10.0).border(1.0,t.border)
  .child(label(format!("{} · {}",signal.name,state_name(&signal.kind)),type_::SM,t.foreground).grow(1.0).wrap())
  .child(label(&signal.created_at,type_::XS,t.muted_foreground)).child(button(t,&format!("prospect-signal-{}",signal.id),"Read evidence",Variant::Ghost).on_press(move|s:&mut App|s.ask_agent(&format!("Read research observation {id} and explain this prospect signal. A missing listing field is not proof that the business lacks that capability.")))));}
 page
}
fn outreach(s:&App,t:&Theme,data:&Workspace)->El {
 let v=&s.prospects;
 let mut page=col().w_full().gap(14.0).child(label(if data.email_connected{"Resend connected. Sending requires confirmed opt-in, an exact approval, and a public HTTPS unsubscribe URL. At most 20 approvals per day."}else{"Connect Resend before sending. Public research contacts can be drafted, but sending requires confirmed opt-in."},type_::SM,t.muted_foreground).wrap())
  .child(button(t,"outreach-connect","Connect Resend",Variant::Outline).on_press(|s:&mut App|s.open_channel("resend")))
  .child(field(t,"outreach-sender","Verified sender email",&v.sender,|s|&mut s.prospects.sender))
  .child(field(t,"outreach-postal","Sender postal address",&v.address,|s|&mut s.prospects.address))
  .child(action(t,"outreach-save-sender","Save sender","sender",json!({"sender":v.sender.text.trim(),"postalAddress":v.address.text.trim()}),v.busy))
  .child(label("Saving a sender invalidates earlier drafts and approvals. Prepare new copy afterward.",type_::XS,t.muted_foreground).wrap());
 if s.channel_setup.is_some() { page=page.child(super::channel_setup::view(s,t)); }
 for m in &data.messages {
  let mut card=col().key(format!("outreach-message-{}",m.id)).w_full().padding(16.0).gap(10.0).radius(8.0).fill(t.accent)
   .child(label(format!("{} · {}",state_name(&m.status),m.subject),type_::SM_MEDIUM,t.foreground).wrap())
   .child(label(format!("From: {}\nTo: {}",m.sender,m.recipient),type_::SM,t.muted_foreground).wrap())
   .child(label(&m.body,type_::SM,t.foreground).wrap().selectable(true));
  if let Some(error)=&m.failure{card=card.child(label(error,type_::SM,t.wrong));}
  if m.status=="DRAFT"{card=card.child(action(t,&format!("outreach-approve-{}",m.id),"Approve this exact email","approve",json!({"id":m.id}),v.busy));}
  if ["DRAFT","APPROVED"].contains(&m.status.as_str()){card=card.child(action(t,&format!("outreach-cancel-{}",m.id),"Cancel","cancel",json!({"id":m.id}),v.busy));}
  page=page.child(card);
 }
 page.child(label("Accepted means the provider accepted the request. Delivered means provider-reported delivery, not a read, reply or sale. Unknown sends are not retried automatically.",type_::XS,t.muted_foreground).wrap())
}

fn state_name(state:&str)->&str {
 match state {
  "NEW"=>"New","RESEARCHING"=>"Researching","READY"=>"Ready","CONTACTED"=>"Contacted","REPLIED"=>"Replied","WON"=>"Won","LOST"=>"Lost",
  "RESEARCH_ONLY"=>"Research only","OPTED_IN"=>"Opted in","SUPPRESSED"=>"Suppressed",
  "NEVER_RUN"=>"Not run yet","OBSERVED"=>"Results saved","NO_DATA"=>"No results","FAILED"=>"Failed","INTERRUPTED"=>"Interrupted","RUNNING"=>"Running",
  "NO_LISTED_WEBSITE"=>"No website in listing","LOW_RATING"=>"Rating at or below 3.5","FEW_REVIEWS"=>"Fewer than 10 reviews","RATING_DROPPED"=>"Rating declined",
  "DRAFT"=>"Needs approval","APPROVED"=>"Approved, queued","SENDING"=>"Sending","ACCEPTED"=>"Accepted by provider","DELIVERED"=>"Delivered","BOUNCED"=>"Bounced","COMPLAINED"=>"Complaint reported","UNKNOWN"=>"Unknown outcome","CANCELLED"=>"Cancelled",
  _=>state,
 }
}
