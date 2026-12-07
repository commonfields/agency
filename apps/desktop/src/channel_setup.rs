//! Native account setup. Credentials stay in secure, transient fields and are
//! sent only to the authenticated API; provider authorization uses the OS sheet.
use crate::api::{ApiResult, Client, enc};
use crate::state::{App, Load};
use rune::TextEdit;
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Google,
    GitHub,
    GoogleAds,
    GoogleBusiness,
    Meta,
    LinkedIn,
    Stripe,
    WordPress,
    Webflow,
    Mcp,
    McpLinear,
    McpJira,
    RecurringTasks,
    Workflows,
    NativeTools,
    NativeApi,
    NativeCredentials,
    NativeActions,
    ResearchDataset,
    ResearchExport,
    ResearchBilling,
    /// Direct data-provider credential, encrypted by the API for this business.
    Research(&'static str),
}
impl Kind {
    pub fn from_key(key: &str) -> Option<Self> {
        Some(match key {
            "google" => Self::Google,
            "github" => Self::GitHub,
            "google_ads" => Self::GoogleAds,
            "google_business" => Self::GoogleBusiness,
            "meta" => Self::Meta,
            "linkedin" => Self::LinkedIn,
            "revenue" => Self::Stripe,
            "wordpress" => Self::WordPress,
            "webflow" => Self::Webflow,
            "mcp" => Self::Mcp,
            "mcp_linear" => Self::McpLinear,
            "mcp_jira" => Self::McpJira,
            "recurring_tasks" => Self::RecurringTasks,
            "workflows" => Self::Workflows,
            "native_tools" => Self::NativeTools,
            "native_api" => Self::NativeApi,
            "native_credentials" => Self::NativeCredentials,
            "native_actions" => Self::NativeActions,
            "research_dataset" => Self::ResearchDataset,
            "research_export" => Self::ResearchExport,
            "research_billing" => Self::ResearchBilling,
            "serpapi" => Self::Research("serpapi"),
            "seo_data" => Self::Research("seo_data"),
            "github_data" => Self::Research("github"),
            "apollo" => Self::Research("apollo"),
            "hunter" => Self::Research("hunter"),
            "harvest" => Self::Research("harvest"),
            "aiark" => Self::Research("aiark"),
            "tikhub" => Self::Research("tikhub"),
            "resend" => Self::Research("resend"),
            "serper" => Self::Research("serper"),
            "scrapecreators" => Self::Research("scrapecreators"),
            "crawl4ai" => Self::Research("crawl4ai"),
            "localfalcon" => Self::Research("localfalcon"),
            "mapsdata" => Self::Research("mapsdata"),
            "openrouter_local" => Self::Research("openrouter_local"),
            _ => return None,
        })
    }
    pub fn key(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::GitHub => "github",
            Self::GoogleAds => "google_ads",
            Self::GoogleBusiness => "google_business",
            Self::Meta => "meta",
            Self::LinkedIn => "linkedin",
            Self::Stripe => "revenue",
            Self::WordPress => "wordpress",
            Self::Webflow => "webflow",
            Self::Mcp => "mcp",
            Self::McpLinear => "mcp_linear",
            Self::McpJira => "mcp_jira",
            Self::RecurringTasks => "recurring_tasks",
            Self::Workflows => "workflows",
            Self::NativeTools => "native_tools",
            Self::NativeApi => "native_api",
            Self::NativeCredentials => "native_credentials",
            Self::NativeActions => "native_actions",
            Self::ResearchDataset => "research_dataset",
            Self::ResearchExport => "research_export",
            Self::ResearchBilling => "research_billing",
            Self::Research(id) => id,
        }
    }
    pub fn path(self, business: &str) -> String {
        let b = enc(business);
        match self {
            Self::GitHub => format!("/api/businesses/{b}/connections"),
            Self::Google => format!("/api/growth/clients/{b}/search-console"),
            Self::Stripe => format!("/api/revenue/clients/{b}"),
            Self::WordPress => format!("/api/businesses/{b}/wordpress"),
            Self::Webflow => format!("/api/businesses/{b}/webflow"),
            Self::Mcp | Self::McpLinear | Self::McpJira => format!("/api/businesses/{b}/mcp-connections"),
            Self::RecurringTasks => format!("/api/businesses/{b}/agent/schedules"),
            Self::Workflows => format!("/api/businesses/{b}/workflows"),
            Self::NativeTools => format!("/api/businesses/{b}/registered-tools"),
            Self::NativeApi => format!("/api/businesses/{b}/custom-providers"),
            Self::NativeCredentials => format!("/api/businesses/{b}/research-provider-catalog"),
            Self::NativeActions => format!("/api/businesses/{b}/custom-api-actions"),
            Self::ResearchDataset => format!("/api/businesses/{b}/research-datasets"),
            Self::ResearchExport => format!("/api/businesses/{b}/research-exports"),
            Self::ResearchBilling => format!("/api/businesses/{b}/research-credit"),
            Self::Research(_) => format!("/api/businesses/{b}/research-connections"),
            _ => format!("/api/ads/clients/{b}"),
        }
    }
    pub fn keyed(self) -> bool {
        matches!(
            self,
            Self::Stripe | Self::WordPress | Self::Webflow | Self::Research(_)
        )
    }
}
#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    pub connection: String,
    pub id: String,
    pub title: String,
    pub bound: bool,
}
#[derive(Debug, Clone, PartialEq)]
pub struct Detail {
    pub configured: bool,
    pub connected: bool,
    pub choices: Vec<Choice>,
    pub warning: Option<String>,
}
pub struct Setup {
    pub generation: u64,
    pub business: String,
    pub kind: Kind,
    pub loaded: Load<Detail>,
    pub task_assisted: bool,
    pub mcp_reviewed_actions: bool,
    pub expanded_action: Option<String>,
    pub task_id: String,
    pub task_time: TextEdit,
    pub task_zone: TextEdit,
    pub task_runs: TextEdit,
    pub task_days: Vec<u8>,
    pub workflow_trigger: &'static str,
    pub workflow_form: bool,
    pub workflow_polled_at: std::time::Instant,
    pub workflow_fetching: bool,
    pub workflow_run: Option<String>,
    pub workflow_request_key: String,
    pub workflow_hook: TextEdit,
    pub workflow_hook_id: Option<String>,
    pub site: TextEdit,
    pub username: TextEdit,
    pub secret: TextEdit,
    pub busy: bool,
    pub authorizing: bool,
    pub error: Option<String>,
    pub confirming_disconnect: bool,
}
// Neither result nor command derives Debug: authorization URLs and inputs can be sensitive.
pub enum Outcome { TaskCreated, WorkflowSaved { reset_form: bool, started: bool, hook: Option<(String,String)> }, Refreshed, Notice(String), Authorize(String) }

pub enum Action {
    ConnectMcp { site: String, username: String, secret: String, reviewed_actions: bool },
    CreateWorkflow(Value),
    WorkflowCommand { id: String, run: bool, body: Value },
    CreateTask(Value),
    Save {
        site: String,
        username: String,
        secret: String,
    },
    Bind(Choice),
    Unbind(Choice),
    Disconnect,
    Authorize,
}
fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}
fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}
impl Client {
    pub fn channel_detail(&self, business: &str, kind: Kind) -> ApiResult<Detail> {
        let path = kind.path(business);
        if matches!(kind, Kind::ResearchDataset | Kind::ResearchExport) {
            return Ok(Detail { configured: true, connected: false, warning: Some(if kind == Kind::ResearchDataset { "Import aggregate numbers or human reference labels, without raw customer or contact data. They remain operator-reported evidence." } else { "Exports are written to Downloads as new CSV files; existing files are preserved. The API enforces business ownership and neutralizes spreadsheet formulas." }.into()), choices: vec![] });
        }
        let status: Value = self.get(&path)?;
        if kind == Kind::GitHub {
            let connector = items(&status, "connectors").iter().find(|c| c["id"] == "github");
            let installed: Value = self.get("/api/github/installations")?;
            let mut choices: Vec<Choice> = Vec::new();
            for repository in items(&installed, "repositories") {
                let installation = text(repository, "installationId");
                let name = text(repository, "fullName");
                if let Some(choice) = choices.iter_mut().find(|c| c.connection == installation) {
                    choice.title.push_str(&format!(", {name}"));
                } else {
                    choices.push(Choice { connection: installation.clone(), id: installation, title: name, bound: true });
                }
            }
            return Ok(Detail {
                configured: connector.is_some_and(|c| c["state"] != "UNAVAILABLE" && c["method"] == "SIGN_IN"),
                connected: connector.is_some_and(|c| c["state"] == "READY"),
                choices,
                warning: connector.map(|c| text(c, "detail")),
            });
        }
        if kind == Kind::Workflows {
            let choices = [items(&status,"workflows").iter().map(|v| Choice { id:text(v,"id"),connection:json!({"kind":"definition","value":v}).to_string(),title:text(v,"title"),bound:v["enabled"]==true }).collect::<Vec<_>>(),
                items(&status,"runs").iter().map(|v| Choice { id:text(v,"id"),connection:json!({"kind":"run","value":v}).to_string(),title:text(v,"title"),bound:false }).collect()].concat();
            return Ok(Detail { configured:true,connected:false,warning:None,choices });
        }
        if matches!(kind,Kind::Mcp | Kind::McpLinear | Kind::McpJira) {
            return Ok(Detail { configured: true,connected: false,warning: None,choices: items(&status,"connections").iter().filter(|v|kind==Kind::Mcp || if kind==Kind::McpLinear {matches!(v["url"].as_str(),Some("https://mcp.linear.app/mcp/readonly" | "https://mcp.linear.app/mcp"))}else{v["url"].as_str()==Some("https://mcp.atlassian.com/v2/mcp")}).map(|v| Choice { id: text(v,"id"),connection: String::new(),title: format!("{} · {} · {}",text(v,"label"),text(v,"url"),if v["active"]!=true {"Revoked"} else if v["reviewedActions"]==true {"Connected · changes require review"}else{"Connected · read only"}),bound: v["active"]==true }).collect() });
        }
        if kind == Kind::RecurringTasks {
            return Ok(Detail { configured: true, connected: false, warning: None, choices: items(&status,"tasks").iter().map(|v| Choice {
                id: text(v,"id"), connection: if v["remainingRuns"]==0 {"exhausted".into()} else {String::new()}, bound: v["enabled"].as_bool().unwrap_or(false),
                title: format!("{} · {} runs left · next {}\n{}\nRecent runs: {}", text(v,"title"),v["remainingRuns"],text(v,"nextRunAt"),text(v,"prompt"),v["runs"]),
            }).collect() });
        }
        if kind == Kind::ResearchBilling {
            let money = |v: &Value| v.as_u64().map(|n|format!("${}.{:06}",n/1000000,n%1000000)).unwrap_or_else(|| "No limit".into());
            return Ok(Detail { configured: true,connected: false,warning: Some(format!("Research credit balance: {}. Last 30 days: {} calls, {} spent. This business's monthly credit limit: {}. Direct-provider subscriptions and credits are billed separately and are not included here.",text(&status,"balance"),status["last30Days"]["calls"],money(&status["last30Days"]["spentMicro"]),money(&status["budget"]["limitMicro"]))),choices: items(&status,"offered").iter().map(|e| Choice { id: text(e,"endpoint"),connection: String::new(),title: format!("{} · {} per call",text(e,"title"),text(e,"price")),bound: false }).collect() });
        }
        if matches!(kind, Kind::NativeApi | Kind::NativeCredentials) {
            return Ok(Detail { configured: true,connected: false,warning: None,choices: items(&status, "providers").iter().map(|p| Choice { id: text(p,"provider"),connection: text(p,"provider"),title: if kind == Kind::NativeCredentials { format!("{} ({})\n{}\n{}",text(p,"name"),text(p,"provider"),text(p,"origin"),text(p,"how")) } else { format!("{} · {} · revision {} · {} operations\nSkipped contracts: {}", text(p,"provider"),text(p,"origin"),p["revision"],items(p,"operations").len(),p["skipped"]) },bound: false }).collect() });
        }
        if kind == Kind::NativeActions {
            let mut choices: Vec<Choice> = items(&status,"actions").iter().take(10).map(|a| Choice { id: text(a,"id"),connection: text(a,"request_hash"),title: format!("{} · {} · {} · expires {}\nRequest hash: {}\n{}",text(a,"provider"),text(a,"operation_id"),text(a,"status"),text(a,"expires_at"),text(a,"request_hash"),serde_json::to_string_pretty(&a["request"]).unwrap_or_default()),bound: a["status"] == "PREPARED" }).collect();
            let mcp:Value=self.get(&format!("/api/businesses/{}/mcp-actions",enc(business)))?;
            choices.extend(items(&mcp,"actions").iter().map(|a| Choice {id:text(a,"id"),connection:format!("mcp:{}",text(a,"requestHash")),title:format!("{} · {} · {} · expires {}\nRequest hash: {}\n{}\n{}",text(&a["request"],"label"),text(&a["request"],"tool"),text(a,"status"),text(a,"expiresAt"),text(a,"requestHash"),serde_json::to_string_pretty(&a["request"]).unwrap_or_default(),serde_json::to_string_pretty(&a["result"]).unwrap_or_default()),bound:a["status"]=="PREPARED" && a["available"]==true}));
            return Ok(Detail { configured:true,connected:false,warning:Some("Review the full destination, tool and arguments before approving. This sends once with this business's credential and may incur provider fees. Started or ambiguous requests cannot replay.".into()),choices });
        }
        if kind == Kind::NativeTools {
            return Ok(Detail { configured: true, connected: false, warning: None,
                choices: items(&status, "tools").iter().map(|tool| Choice {
                    connection: text(tool, "id"), id: text(tool, "id"),
                    title: format!("{} · revision {}", text(tool, "name"), tool["revision"].as_i64().unwrap_or(1)), bound: true,
                }).collect(),
            });
        }
        // Direct research providers use the same encrypted credential store.
        if let Kind::Research(provider) = kind {
            let providers = items(&status, "providers");
            let entry = providers.iter().find(|p| p["id"] == provider);
            let configured = status["available"] == true && entry.is_some();
            let connected = entry.is_some_and(|p| p["connected"] == true);
            let shared: Option<Value> = self.get("/api/shared-research-credentials").ok();
            let choices = shared.as_ref().map(|v| items(v, "credentials").iter()
                .filter(|c| c["provider"] == provider && c["status"] == "ACTIVE")
                .map(|c| Choice {
                    connection: text(c, "id"), id: text(c, "id"), title: text(c, "label"),
                    bound: entry.is_some_and(|p| p["connectionScope"] == "shared")
                        && items(c, "businesses").iter().any(|b| b.as_str() == Some(business)),
                }).collect()).unwrap_or_default();
            return Ok(Detail {
                configured, connected, choices,
                warning: if shared.is_none() { Some("Shared account keys could not be loaded; a private business key still works.".into()) } else { None },
            });
        }
        let configured = if kind.keyed() || kind == Kind::Google {
            status["configured"].as_bool().unwrap_or(false)
        } else {
            status["providers"][kind.key()]["configured"]
                .as_bool()
                .unwrap_or(false)
        };
        let mut choices = Vec::new();
        let mut warning = None;
        let connected = if kind.keyed() {
            status["connection"]["status"] == "ACTIVE"
        } else if kind == Kind::Google {
            status["binding"].is_object()
        } else {
            items(&status, "bindings")
                .iter()
                .any(|b| b["provider"] == kind.key())
        };
        if kind == Kind::Google {
            if status["binding"].is_object() {
                let b = &status["binding"];
                choices.push(Choice {
                    connection: text(b, "connectionId"),
                    id: text(b, "siteUrl"),
                    title: text(b, "siteUrl"),
                    bound: true,
                });
            }
        } else if !kind.keyed() {
            for b in items(&status, "bindings")
                .iter()
                .filter(|b| b["provider"] == kind.key())
            {
                choices.push(Choice {
                    connection: text(b, "connectionId"),
                    id: text(b, "id"),
                    title: text(b, "name"),
                    bound: true,
                });
            }
        }
        if !kind.keyed() && configured {
            for c in items(&status, "connections").iter().filter(|c| {
                c["status"] == "ACTIVE"
                    && if kind == Kind::Google {
                        c["searchConsole"] == true
                    } else {
                        c["provider"] == kind.key()
                    }
            }) {
                let connection = text(c, "id");
                let result: ApiResult<Value> = if kind == Kind::Google {
                    self.get(&format!("{path}/sites?connectionId={}", enc(&connection)))
                } else {
                    self.get(&format!(
                        "/api/ads/connections/{}/accounts",
                        enc(&connection)
                    ))
                };
                match result {
                    Ok(result) => {
                        for item in items(
                            &result,
                            if kind == Kind::Google {
                                "sites"
                            } else {
                                "accounts"
                            },
                        ) {
                            if kind != Kind::Google && item["active"] == false {
                                continue;
                            }
                            let id = text(
                                item,
                                if kind == Kind::Google {
                                    "siteUrl"
                                } else {
                                    "externalId"
                                },
                            );
                            let title = if kind == Kind::Google {
                                id.clone()
                            } else {
                                text(item, "name")
                            };
                            choices.push(Choice {
                                connection: connection.clone(),
                                id,
                                title: format!(
                                    "{title} · {}",
                                    text(
                                        c,
                                        if kind == Kind::Google {
                                            "googleEmail"
                                        } else {
                                            "displayName"
                                        }
                                    )
                                ),
                                bound: false,
                            });
                        }
                    }
                    Err(crate::api::ApiError::Unauthorized) => {
                        return Err(crate::api::ApiError::Unauthorized);
                    }
                    Err(_) => {
                        warning = Some(
                            "Some accounts could not be listed. Check again or reconnect.".into(),
                        )
                    }
                }
            }
        }
        Ok(Detail {
            configured,
            connected,
            choices,
            warning,
        })
    }
    pub fn channel_action(
        &self,
        business: &str,
        kind: Kind,
        action: Action,
    ) -> ApiResult<Outcome> {
        let base = kind.path(business);
        let response: Value = match action {
            Action::CreateWorkflow(body) if kind == Kind::Workflows => {
                let value:Value=self.post(&base,body)?;
                return Ok(Outcome::WorkflowSaved {reset_form:true,started:false,hook:value["hookSecret"].as_str().zip(value["id"].as_str()).map(|(token,id)|(id.into(),token.into()))});
            },
            Action::WorkflowCommand {id,run,body} if kind == Kind::Workflows => {
                let started=body["action"]=="START";
                let value:Value=self.post(&format!("{base}/{}{}/commands",if run {"runs/"}else{""},enc(&id)),body)?;
                return Ok(Outcome::WorkflowSaved {reset_form:false,started,hook:value["hookSecret"].as_str().map(|token|(id,token.into()))});
            },
            Action::ConnectMcp { site, username, secret, reviewed_actions } if matches!(kind,Kind::Mcp | Kind::McpLinear | Kind::McpJira) => {
                let mut body=if kind==Kind::McpLinear {json!({"preset":"linear","label":if username.trim().is_empty(){"Linear"}else{username.trim()},"url":if reviewed_actions {"https://mcp.linear.app/mcp"}else{"https://mcp.linear.app/mcp/readonly"},"authKind":"BEARER","credential":secret.trim()})}
                  else if kind==Kind::McpJira {json!({"preset":"jira","label":"Jira (Atlassian)","url":"https://mcp.atlassian.com/v2/mcp","authKind":"BASIC","credential":format!("{}:{}",username.trim(),secret.trim())})}
                  else {json!({ "label": username.trim(),"url": site.trim() })};
                body["allowReviewedActions"]=json!(reviewed_actions);
                if kind==Kind::Mcp && !secret.trim().is_empty() { body["credential"]=json!(secret.trim()); }
                let result:Value=self.post(&base,body)?;
                return Ok(Outcome::Notice(format!("Connected and checked {} tools; {} are callable read-only tools. {}{}",result["tools"],result["readOnlyTools"],if result["catalogTruncated"]==true {"The server catalog exceeded the discovery limit, so this list is partial. "}else{""},if reviewed_actions {"Changes require a saved request and your exact approval."}else{"Changes are not enabled through this connection."})));
            },
            Action::Unbind(c) if matches!(kind,Kind::Mcp | Kind::McpLinear | Kind::McpJira) => self.call("DELETE",&format!("{base}/{}",enc(&c.id)),None)?,
            Action::CreateTask(body) if kind == Kind::RecurringTasks => {let _: Value=self.post(&base,body)?;return Ok(Outcome::TaskCreated);},
            Action::Bind(c) if kind == Kind::RecurringTasks => self.call("PATCH",&format!("{base}/{}",enc(&c.id)),Some(json!({ "enabled": !c.bound })))?,
            Action::Unbind(c) if kind == Kind::RecurringTasks => self.call("DELETE",&format!("{base}/{}",enc(&c.id)),None)?,
            Action::Save { site, username, secret } if kind == Kind::NativeTools => {
                let manifest = if site.trim().starts_with('{') { serde_json::from_str::<Value>(site.trim()).map_err(|_| crate::api::ApiError::Status(422,"InvalidManifest".into()))? }
                    else if ["tools.github_read","tools.npm_read","tools.stripe_read"].contains(&site.trim()) { json!({ "kind": "CLI_READ", "driver": site.trim().trim_start_matches("tools.").trim_end_matches("_read") }) }
                    else { json!({ "kind": "API_READ", "endpointId": site.trim() }) };
                self.post(&base, json!({ "name": username.trim(), "description": secret.trim(), "manifest": manifest }))?
            },
            Action::Save { site, .. } if kind == Kind::ResearchBilling => {
                let value = site.trim();
                let limit: Option<u64> = if value.is_empty() { None } else {
                    let parts: Vec<&str> = value.split('.').collect();
                    if parts.len()>2 || parts[0].is_empty() || !parts[0].chars().all(|c|c.is_ascii_digit()) || parts.get(1).is_some_and(|s| s.len()>6 || !s.chars().all(|c|c.is_ascii_digit())) { return Err(crate::api::ApiError::Status(422,"InvalidBudget".into())); }
                    let whole = parts[0].parse::<u64>().map_err(|_| crate::api::ApiError::Status(422,"InvalidBudget".into()))?;
                    if whole>100000 { return Err(crate::api::ApiError::Status(422,"InvalidBudget".into())); }
                    let fraction = format!("{:0<6}",parts.get(1).copied().unwrap_or("0")).parse::<u64>().map_err(|_| crate::api::ApiError::Status(422,"InvalidBudget".into()))?;
                    Some(whole*1000000+fraction)
                };
                self.call("PUT",&format!("/api/businesses/{}/research-budget",enc(business)),Some(json!({ "monthlyLimitMicro": limit })))?
            },
            Action::Save { site, username, secret } if kind == Kind::NativeApi => {
                let document: Value = serde_json::from_str(secret.trim()).map_err(|_| crate::api::ApiError::Status(422,"InvalidOpenApi".into()))?;
                let result: Value = self.post(&base,json!({ "provider": site.trim(), "name": username.trim(), "authentication": document["authentication"], "spec": document["spec"] }))?;
                return Ok(Outcome::Notice(format!("Imported {} operations; {} unsupported operations were skipped. Review the contract list below.",items(&result,"imported").len(),items(&result,"skipped").len())));
            },
            Action::Save { site, username, secret } if kind == Kind::NativeCredentials => {
                let saved: Value = self.call("PUT", "/api/shared-research-credentials",Some(json!({ "provider": site.trim(),"label": username.trim(),"credential": secret.trim() })))?;
                self.call("PUT", &format!("/api/businesses/{}/research-credential-grants/{}",enc(business),enc(&text(&saved,"id"))),Some(json!({})))?
            },
            Action::Save { site, username, secret } if kind == Kind::ResearchDataset => {
                let dataset: Value = serde_json::from_str(secret.trim()).map_err(|_| crate::api::ApiError::Status(422,"InvalidDataset".into()))?;
                let rows = &dataset["rows"];
                let body = if username.trim().eq_ignore_ascii_case("CLASSIFICATIONS") { json!({ "kind": "CLASSIFICATIONS","title": site.trim(),"domain": dataset["domain"],"classifications": rows }) } else { json!({ "kind": "SERIES","title": site.trim(),"domain": dataset["domain"],"series": rows }) };
                let imported: Value = self.post(&base,body)?;
                return Ok(Outcome::Notice(format!("Imported operator-reported dataset. Observation ID: {}",text(&imported,"observationId"))));
            },
            Action::Save { site, username, .. } if kind == Kind::ResearchExport => {
                use std::io::Write;
                if site.len()!=36 || !site.chars().all(|c| c.is_ascii_hexdigit() || c=='-') || !["keywords","pages","links","answers","months","snapshots","results","series","classifications"].contains(&username.trim()) { return Err(crate::api::ApiError::Status(422,"InvalidExport".into())); }
                let export: Value = self.get(&format!("{base}/{}?section={}&as=json",enc(site.trim()),enc(username.trim())))?;
                let dir = std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join("Downloads")).ok_or_else(|| crate::api::ApiError::Decode("Downloads unavailable".into()))?;
                let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
                let path = dir.join(format!("openrecord-{}-{}-{time}.csv",site.trim(),username.trim()));
                let content = export["content"].as_str().ok_or_else(|| crate::api::ApiError::Decode("Export response invalid".into()))?;
                let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| crate::api::ApiError::Decode("Export file unavailable".into()))?;
                if file.write_all(content.as_bytes()).and_then(|_| file.sync_all()).is_err() { drop(file); let _ = std::fs::remove_file(&path); return Err(crate::api::ApiError::Decode("Export write failed".into())); }
                return Ok(Outcome::Notice(format!("Saved {} of {} rows to {}.{}",export["rows"],export["total"],path.display(),if export["truncated"]==true { " The export was truncated at 1,000 rows." } else { "" })));
            },
            Action::Bind(c) if kind == Kind::NativeActions => {
                let (path,hash)=if let Some(hash)=c.connection.strip_prefix("mcp:") {(format!("/api/businesses/{}/mcp-actions/{}/approve",enc(business),enc(&c.id)),hash)}else{(format!("{base}/{}/approve",enc(&c.id)),c.connection.as_str())};
                let result: Value = self.post(&path,json!({ "requestHash": hash }))?;
                return Ok(Outcome::Notice(if result["status"]=="SUCCEEDED" { "Provider acknowledged the exact request. Confirm its external outcome separately." } else if result["status"]=="AMBIGUOUS" { "The provider outcome is unknown. Inspect the provider before preparing another request; this request cannot replay." } else { "The provider rejected the request. This request cannot replay." }.into()));
            },
            Action::Unbind(c) if kind == Kind::NativeActions => {let path=if c.connection.starts_with("mcp:") {format!("/api/businesses/{}/mcp-actions/{}",enc(business),enc(&c.id))}else{format!("{base}/{}",enc(&c.id))};self.call("DELETE",&path,None)?},
            Action::Unbind(c) if kind == Kind::NativeTools => self.call("DELETE", &format!("{base}/{}", enc(&c.id)), None)?,
            Action::Authorize => {
                if kind == Kind::GitHub {
                    return self.desktop_authorization(&format!("/api/businesses/{}/github/connect", enc(business)), json!({})).map(Outcome::Authorize);
                }
                let (path, body) = if kind == Kind::Google {
                    (
                        "/api/growth/ga4/connect",
                        json!({ "businessId": business, "connectionId": null, "returnTo": "CHANNELS" }),
                    )
                } else {
                    (
                        "/api/ads/connect",
                        json!({ "provider": kind.key(), "businessId": business }),
                    )
                };
                return self.desktop_authorization(path, body).map(Outcome::Authorize);
            }
            Action::Save {
                site,
                username,
                secret,
            } if kind == Kind::WordPress => self.post(
                &base,
                json!({ "siteUrl": site, "username": username, "appPassword": secret }),
            )?,
            // A token that opens several sites needs one named; the site ID field carries it.
            Action::Save { site, secret, .. } if kind == Kind::Webflow => {
                let mut body = json!({ "token": secret.trim() });
                if !site.trim().is_empty() {
                    body["siteId"] = json!(site.trim());
                }
                let r: Value = self.post(&base, body)?;
                if let Some(sites) = r["chooseSite"].as_array().filter(|x| !x.is_empty()) {
                    let names = sites
                        .iter()
                        .map(|x| format!("{} ({})", text(x, "name"), text(x, "siteId")))
                        .collect::<Vec<_>>()
                        .join(", ");
                    return Err(crate::api::ApiError::Status(
                        409,
                        json!({ "reason": "ChooseSite", "sites": names }).to_string(),
                    ));
                }
                r
            }
            Action::Save { secret, username, .. } if matches!(kind, Kind::Research(_)) => {
                if username.trim().is_empty() {
                    self.call("PUT", &format!("{base}/{}", kind.key()), Some(json!({ "credential": secret.trim() })))?
                } else {
                    let saved: Value = self.call("PUT", "/api/shared-research-credentials", Some(json!({ "provider": kind.key(), "label": username.trim(), "credential": secret.trim() })))?;
                    let id = text(&saved, "id");
                    self.call("PUT", &format!("/api/businesses/{}/research-credential-grants/{}", enc(business), enc(&id)), Some(json!({})))?
                }
            },
            Action::Bind(c) if matches!(kind, Kind::Research(_)) => self.call("PUT", &format!("/api/businesses/{}/research-credential-grants/{}", enc(business), enc(&c.id)), Some(json!({})))?,
            Action::Unbind(c) if matches!(kind, Kind::Research(_)) => self.call("DELETE", &format!("/api/businesses/{}/research-credential-grants/{}", enc(business), enc(&c.id)), None)?,
            Action::Save { secret, .. } if kind == Kind::Stripe => {
                self.post(&format!("{base}/stripe"), json!({ "key": secret }))?
            }
            Action::Bind(c) => self.post(
                &format!(
                    "{base}/{}",
                    if kind == Kind::Google {
                        "binding"
                    } else {
                        "bindings"
                    }
                ),
                if kind == Kind::Google {
                    json!({ "connectionId": c.connection, "siteUrl": c.id })
                } else {
                    json!({ "connectionId": c.connection, "externalId": c.id })
                },
            )?,
            Action::Unbind(c) if kind == Kind::GitHub => self.post(&format!("/api/github/installations/{}/disconnect", enc(&c.connection)), json!({}))?,
            Action::Unbind(c) => self.post(
                &if kind == Kind::Google {
                    format!("{base}/binding/end")
                } else {
                    format!("{base}/bindings/{}/end", enc(&c.id))
                },
                json!({}),
            )?,
            Action::Disconnect if kind == Kind::WordPress || kind == Kind::Webflow => {
                self.call("DELETE", &base, None)?
            }
            Action::Disconnect if matches!(kind, Kind::Research(_)) => {
                self.call("DELETE", &format!("{base}/{}", kind.key()), None)?
            }
            Action::Disconnect if kind == Kind::ResearchBilling => self.call("PUT",&format!("/api/businesses/{}/research-budget",enc(business)),Some(json!({ "monthlyLimitMicro": null })))?,
            Action::Disconnect if kind == Kind::Stripe => {
                self.post(&format!("{base}/stripe/disconnect"), json!({}))?
            }
            _ => return Ok(Outcome::Refreshed),
        };
        let _ = response;
        Ok(Outcome::Refreshed)
    }
}
impl App {
    pub fn open_channel(&mut self, key: &str) {
        let (Some(kind), Some(business)) = (Kind::from_key(key), self.active.clone()) else {
            return;
        };
        self.close_channel();
        self.channel_generation += 1;
        let generation = self.channel_generation;
        self.channel_setup = Some(Setup {
            generation,
            business: business.clone(),
            kind,
            loaded: Load::Loading,
            task_assisted: false,
            mcp_reviewed_actions: false,
            expanded_action: None,
            task_id: crate::api::uuid(),
            task_time: TextEdit::new("09:00"),
            task_zone: TextEdit::new("UTC"),
            task_runs: TextEdit::new("30"),
            task_days: vec![0,1,2,3,4,5,6],
            workflow_trigger: "MANUAL",
            workflow_form: false,
            workflow_polled_at: std::time::Instant::now(),
            workflow_fetching: true,
            workflow_run: None,
            workflow_request_key: crate::api::uuid(),
            workflow_hook: TextEdit::new("").secure(),
            workflow_hook_id: None,
            site: TextEdit::new(""),
            username: TextEdit::new(""),
            secret: if matches!(kind,Kind::NativeTools | Kind::NativeApi | Kind::ResearchDataset | Kind::RecurringTasks | Kind::Workflows) { TextEdit::new("") } else { TextEdit::new("").secure() },
            busy: false,
            authorizing: false,
            error: None,
            confirming_disconnect: false,
        });
        self.net.channel_detail(generation, business, kind);
    }
    pub fn create_recurring_task(&mut self) {
        let selection = self.turn_selection();
        let Some(p) = &self.channel_setup else { return };
        let Ok(runs) = p.task_runs.text.trim().parse::<u32>() else { self.notice = Some("Enter a number of runs from 1 to 10000.".into()); return };
        let mut body = json!({ "mode": if p.task_assisted {"ASSISTED"} else {"READ_ONLY"}, "id": p.task_id, "title": p.site.text.trim(), "prompt": p.secret.text.trim(), "runs": runs,
            "schedule": { "kind": "daily", "time": p.task_time.text.trim(), "timeZone": p.task_zone.text.trim(), "weekdays": p.task_days } });
        if let Some(selection) = selection { body["selection"] = selection; }
        self.channel_action(Action::CreateTask(body));
    }
    pub fn close_channel(&mut self) {
        self.channel_setup = None;
        crate::native_preview::cancel_authorization();
    }
    pub fn channel_action(&mut self, action: Action) {
        let Some(p) = &mut self.channel_setup else {
            return;
        };
        if p.busy {
            return;
        }
        p.busy = true;
        p.error = None;
        self.net
            .channel_action(p.generation, p.business.clone(), p.kind, action);
    }
    pub fn save_channel(&mut self) {
        let Some(p) = &self.channel_setup else { return };
        let action = if matches!(p.kind,Kind::Mcp | Kind::McpLinear | Kind::McpJira) { Action::ConnectMcp { site:p.site.text.clone(),username:p.username.text.clone(),secret:p.secret.text.clone(),reviewed_actions:p.mcp_reviewed_actions } } else { Action::Save {
            site: p.site.text.clone(),
            username: p.username.text.clone(),
            secret: p.secret.text.clone(),
        } };
        self.channel_action(action);
    }
    pub fn reload_channel(&mut self) {
        let Some(p) = &mut self.channel_setup else {
            return;
        };
        p.loaded = Load::Loading;
        if p.kind == Kind::Workflows { p.workflow_fetching=true; p.workflow_polled_at=std::time::Instant::now(); }
        self.net
            .channel_detail(p.generation, p.business.clone(), p.kind);
    }
}

/// Provider responses may contain private details. Show only known local copy.
pub fn error_message(error: &crate::api::ApiError) -> String {
    if let crate::api::ApiError::Status(_, body) = error {
        let reason = serde_json::from_str::<Value>(body).ok().and_then(|v| {
            v.get("reason")
                .or_else(|| if v["_tag"]=="WorkflowRefused" {v.get("code")}else{v.get("_tag")})
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        let copy = match reason.as_deref() {
            Some("STALE_RUN" | "NOT_WAITING") => Some("This workflow run changed. Refresh its status before deciding."),
            Some("DISABLED" | "EXHAUSTED" | "REMOVED") => Some("This workflow trigger is disabled, removed or out of approved occurrences. Review its saved state."),
            Some("BUSY" | "LIMIT") => Some("The workflow limit is reached. Finish or cancel an existing run, or remove an unused trigger."),
            Some("INVALID_STATE") => Some("That action is unavailable in the run's current state. Refresh before trying again."),
            Some("InvalidWorkflow") => Some("Check the title, steps, time zone and run allowance. Nothing was saved."),
            Some("SecretKeyRefused" | "NotARestrictedKey") => Some(
                "Use a Stripe restricted read-only key beginning with rk_live_ or rk_test_. Full secret keys are refused.",
            ),
            Some("KeyInvalid" | "RevenueKeyRefused") => {
                Some("Stripe refused this key. Check the key or create a replacement.")
            }
            Some("KeyCannotReadCharges") => Some(
                "This key cannot read charges. Give the restricted key read-only access to Charges in Stripe.",
            ),
            Some("SiteAUTH") => Some(
                "WordPress refused the username or application password. Check them and try again.",
            ),
            Some("CannotPublish") => {
                Some("This WordPress user must be allowed to publish and edit pages and posts.")
            }
            Some("SiteREST_UNAVAILABLE") => {
                Some("The WordPress REST API is not available at this website.")
            }
            Some("WebflowAUTH" | "WebflowUNAUTHORIZED" | "WebflowFORBIDDEN") => {
                Some("Webflow refused this token. Create a new site API token and try again.")
            }
            Some("TokenMissingScope") => Some(
                "This Webflow token can't read the site's pages and CMS. Create a site API token with Pages and CMS access (read and write).",
            ),
            Some("SiteNotFound") => {
                Some("No Webflow site was found for this token, or the site ID doesn't match it.")
            }
            Some("CredentialFormat") => Some(
                "The credential format does not match this provider. Copy the API key from its dashboard.",
            ),
            Some("ProviderQuota") => {
                Some("The provider's rate limit was reached. Try again later.")
            }
            Some("ProviderUnavailable") => {
                Some("The provider did not answer. Check the connection and try again.")
            }
            Some("AdsReauthorizationRequired" | "Ga4ReauthorizationRequired") => {
                Some("This sign-in expired. Sign in with the provider again.")
            }
            _ => None,
        };
        if let Some(copy) = copy {
            return copy.into();
        }
        if reason.as_deref() == Some("ChooseSite") {
            let sites = serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|v| v.get("sites").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            return format!(
                "This token opens more than one Webflow site: {sites}. Paste the ID of the site for this business, then connect again."
            );
        }
    }
    error.message()
}
#[cfg(test)]
mod tests {
    #[test]
    fn provider_errors_do_not_expose_their_raw_body() {
        let e = crate::api::ApiError::Status(
            409,
            r#"{"reason":"unknown","key":"private-provider-detail"}"#.into(),
        );
        assert!(!super::error_message(&e).contains("private-provider-detail"));
        let e = crate::api::ApiError::Status(409, r#"{"reason":"SecretKeyRefused"}"#.into());
        assert!(super::error_message(&e).contains("restricted read-only"));
    }
}
