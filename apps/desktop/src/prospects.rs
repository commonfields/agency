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
}
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Monitor { pub id:String,pub list_id:String,pub query:String,pub enabled:bool,pub next_run_at:String,pub last_status:String,pub last_error:Option<String> }
#[derive(Debug,Clone,PartialEq,Deserialize)]
pub struct Message { pub id:String,pub prospect_id:String,pub recipient:String,pub sender:String,pub subject:String,pub body:String,pub status:String,pub failure:Option<String> }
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
 pub data:Load<Workspace>,pub tab:usize,pub list:Option<String>,pub selected:Option<String>,pub busy:bool,pub error:Option<String>,
 pub offset:usize,pub generation:u64,
 pub name:TextEdit,pub query:TextEdit,pub search:TextEdit,
 pub email:TextEdit,pub consent:TextEdit,pub subject:TextEdit,pub body:TextEdit,pub sender:TextEdit,pub address:TextEdit,pub notes:TextEdit,
}
impl Default for View { fn default()->Self { Self {
 offset:0,generation:0,data:Load::Idle,tab:0,list:None,selected:None,busy:false,error:None,name:TextEdit::new(""),query:TextEdit::new(""),search:TextEdit::new(""),
 email:TextEdit::new(""),consent:TextEdit::new(""),subject:TextEdit::new(""),body:TextEdit::new(""),sender:TextEdit::new(""),address:TextEdit::new(""),notes:TextEdit::new(""),
} } }
impl Client {
 pub fn prospects(&self,business:&str,list:Option<&str>,offset:usize)->ApiResult<Workspace>{self.get(&format!("/api/businesses/{}/prospects?offset={offset}{}",enc(business),list.map(|id|format!("&listId={}",enc(id))).unwrap_or_default()))}
 pub fn prospect_action(&self,business:&str,action:&str,body:serde_json::Value)->ApiResult<()> {
  self.post::<serde_json::Value>(&format!("/api/businesses/{}/prospects/{}",enc(business),enc(action)),body).map(|_|())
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
   Some("ImportRequiresMapsSearchObservation")=>Some("Use the saved observation ID from a local-business Maps search."),
   _=>None,
  };
  if let Some(copy)=copy { return copy.into(); }
 }
 error.message()
}
