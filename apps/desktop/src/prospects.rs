use serde::Deserialize;
use rune::TextEdit;
use crate::{api::{Client,ApiResult,enc},state::Load};

#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct List { pub id:String,pub name:String,pub count:usize }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Prospect {
 pub id:String,pub list_id:String,pub list_name:String,pub name:String,pub website:Option<String>,pub phone:Option<String>,pub address:Option<String>,
 pub rating:Option<String>,pub review_count:Option<i64>,pub observation_id:String,pub observed_at:String,
 pub email:Option<String>,pub contact_state:String,pub contact_revision:i64,pub revision:i64,pub stage:String,pub notes:String,
 #[serde(default)]pub category:Option<String>,#[serde(default)]pub city:Option<String>,#[serde(default)]pub socials:Vec<Social>,
 #[serde(default)]pub public_email:Option<String>,#[serde(default)]pub checked_at:Option<String>,#[serde(default)]pub website_check:Option<WebsiteCheck>,
 #[serde(default)]pub signal_kinds:Vec<String>,#[serde(default)]pub people:Vec<Person>,
}
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Social { pub network:String,pub url:Option<String> }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Person { pub name:String,pub role:Option<String>,pub email:Option<String>,pub linkedin:Option<String> }
#[derive(Debug,Clone,PartialEq,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct WebsiteCheck {
 pub reachable:bool,pub https:bool,#[serde(default)]pub copyright_year:Option<i64>,pub booking:bool,pub ordering:bool,pub menu:bool,pub checkout:bool,
 #[serde(default)]pub emails:Vec<String>,#[serde(default)]pub ads:Vec<String>,
}
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Monitor { pub id:String,pub list_id:String,pub query:String,pub enabled:bool,pub next_run_at:String,pub last_status:String,pub last_error:Option<String> }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Message { pub id:String,pub prospect_id:String,#[serde(default)]pub prospect_name:String,pub recipient:String,pub sender:String,pub subject:String,pub body:String,pub status:String,pub failure:Option<String> }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Signal { pub id:String,pub name:String,pub kind:String,pub observation_id:String,pub created_at:String }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Sender { pub sender:String,pub postal_address:String }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Workspace {
 #[serde(rename="listId")]pub list_id:Option<String>,pub offset:usize,#[serde(rename="nextOffset")]pub next_offset:Option<usize>,
 pub lists:Vec<List>,pub prospects:Vec<Prospect>,pub monitors:Vec<Monitor>,pub messages:Vec<Message>,pub signals:Vec<Signal>,pub settings:Option<Sender>,
 #[serde(rename="emailConnected")]pub email_connected:bool,pub coverage:String,
}
pub struct View {
 pub data:Load<Workspace>,pub tab:usize,pub list:Option<String>,pub selected:Option<String>,
 /// Rows ticked in the table, by prospect id.
 pub checked:std::collections::BTreeSet<String>,
 pub busy:bool,pub error:Option<String>,
 pub offset:usize,pub generation:u64,
 /// The built-in search ("dentist in Austin, US"), the new list's name field being open, and the last action's result.
 pub find:TextEdit,pub naming:bool,pub done:Option<String>,
 pub name:TextEdit,pub query:TextEdit,pub search:TextEdit,
 pub email:TextEdit,pub consent:TextEdit,pub subject:TextEdit,pub body:TextEdit,pub sender:TextEdit,pub address:TextEdit,pub notes:TextEdit,
}
impl Default for View { fn default()->Self { Self {
 offset:0,generation:0,find:TextEdit::new(""),naming:false,done:None,data:Load::Idle,tab:0,list:None,selected:None,checked:std::collections::BTreeSet::new(),busy:false,error:None,name:TextEdit::new(""),query:TextEdit::new(""),search:TextEdit::new(""),
 email:TextEdit::new(""),consent:TextEdit::new(""),subject:TextEdit::new(""),body:TextEdit::new(""),sender:TextEdit::new(""),address:TextEdit::new(""),notes:TextEdit::new(""),
} } }
impl Client {
 pub fn prospects(&self,business:&str,list:Option<&str>,offset:usize)->ApiResult<Workspace>{self.get(&format!("/api/businesses/{}/prospects?offset={offset}{}",enc(business),list.map(|id|format!("&listId={}",enc(id))).unwrap_or_default()))}
 pub fn prospect_action(&self,business:&str,action:&str,body:serde_json::Value)->ApiResult<serde_json::Value> {
  self.post::<serde_json::Value>(&format!("/api/businesses/{}/prospects/{}",enc(business),enc(action)),body)
 }
}

pub fn error_message(error:&crate::api::ApiError)->String {
 if let crate::api::ApiError::Status(_,body)=error {
  let value=serde_json::from_str::<serde_json::Value>(body).ok();
  let reason=value.as_ref().and_then(|v|v.get("reason")).and_then(|v|v.as_str());
  let copy=match reason {
   Some("StaleDraftOrOptInRequired")=>Some("Record the recipient's opt-in and prepare a current draft before approval."),
   Some("ContactChangedRefreshFirst"|"ProspectChangedRefreshFirst")=>Some("This contact changed. Refresh the workspace and try again."),
   Some("RecipientSuppressed")=>Some("This address is suppressed. It cannot receive further outreach."),
   Some("SenderAndContactRequired")=>Some("Save a sender in Outreach and a contact email on the prospect first."),
   Some("ResendNotConnected")=>Some("Connect Resend in Outreach before approving an email."),
   Some("PublicHttpsUnsubscribeUrlRequired"|"PublicUnsubscribeUrlChangedPrepareAgain")=>Some("A public HTTPS unsubscribe address must be configured on the server. Prepare a new draft after setup."),
   Some("DailySendLimit")=>Some("This business has reached its limit of 20 email approvals in 24 hours."),
   Some("MonitorLimitTen")=>Some("Pause an existing monitor first. A business can run at most 10 daily searches."),
   Some("ImportRequiresMapsSearchObservation")=>Some("Use the saved observation ID from a business search."),
   _=>None,
  };
  if let Some(copy)=copy { return copy.into(); }
 }
 error.message()
}

/// "dentist in Austin, US": the kind, the city and an optional country code.
pub fn parse_find(text:&str)->Option<(String,String,Option<String>)> {
 let t=text.trim();
 let at=t.to_lowercase().rfind(" in ")?;
 let (kind,rest)=(t[..at].trim(),t[at+4..].trim());
 let (city,country)=match rest.rsplit_once(',') { Some((c,cc)) if cc.trim().len()==2 && cc.trim().chars().all(|c|c.is_ascii_alphabetic())=>(c.trim(),Some(cc.trim().to_uppercase())), _=>(rest,None) };
 (kind.len()>=2 && city.len()>=2).then(||(kind.to_string(),city.to_string(),country))
}

#[cfg(test)]
mod tests {
 #[test]
 fn a_search_reads_as_kind_city_and_country() {
  assert_eq!(super::parse_find("dentist in Austin, us"),Some(("dentist".into(),"Austin".into(),Some("US".into()))));
  assert_eq!(super::parse_find("coffee shops in New York"),Some(("coffee shops".into(),"New York".into(),None)));
  assert_eq!(super::parse_find("dentists"),None);
 }
}

/// What a finished action did, in words, for the line under the toolbar.
pub fn outcome(value:&serde_json::Value)->Option<String> {
 let d=value.get("data")?;
 let n=|k:&str|d.get(k).and_then(|v|v.as_u64());
 if let Some(i)=n("imported") { return Some(if i==0 { d.get("note").and_then(|v|v.as_str()).unwrap_or("No new businesses found.").to_string() } else { format!("Added {i} businesses. Check their websites to see what each one needs.") }); }
 if d.get("status").and_then(|v|v.as_str()).is_some_and(|s|s!="OBSERVED") { return Some(d.get("note").and_then(|v|v.as_str()).unwrap_or("The search found nothing.").to_string()); }
 if let Some(c)=n("checked") { let left=n("remaining").unwrap_or(0); return Some(if left>0 { format!("Checked {c} websites. {left} left: check again to continue.") } else { format!("Checked {c} websites.") }); }
 None
}
