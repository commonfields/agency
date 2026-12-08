//! Links can supply draft text, never identity, server, tools or authorization.
pub fn parse(raw:&str)->Result<String,&'static str> {
    if raw.len()>20000 { return Err("The linked prompt is too long."); }
    let url=url::Url::parse(raw).map_err(|_|"Invalid OpenRecord link.")?;
    if url.scheme()!="openrecord" || url.host_str()!=Some("new") || !url.username().is_empty() || url.password().is_some() || url.port().is_some() || !url.path().is_empty() || url.fragment().is_some() { return Err("This OpenRecord link is not a prompt link."); }
    let pairs:Vec<_>=url.query_pairs().collect();
    if pairs.len()!=1 || pairs[0].0!="prompt" { return Err("A prompt link must contain only its prompt."); }
    let prompt:String=pairs[0].1.chars().filter(|c|(!c.is_control() || *c=='\n' || *c=='\t') && !matches!(*c,'\u{00ad}'|'\u{034f}'|'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}'|'\u{e0000}'..='\u{e007f}')).collect();
    let prompt=prompt.trim();
    if prompt.is_empty() || prompt.len()>4000 { return Err("A linked prompt must be 1–4,000 bytes."); }
    Ok(prompt.into())
}
pub fn receive(s:&mut crate::state::App,raw:&str,_tx:&mut rune::Tx) {
    // Authorization callbacks are owned by the OS authorization session.
    if !raw.starts_with("openrecord://new") { return; }
    match parse(raw) {
        Ok(prompt)=>{s.linked_prompt=Some(prompt);s.notice=Some("A linked prompt is ready. Open Chat actions → Use linked prompt to review it. Your current draft has been kept.".into());},
        Err(e)=>s.notice=Some(e.into()),
    }
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn links_never_change_identity_or_run_a_prompt() {
    assert_eq!(parse("openrecord://new?prompt=Review%20this%20%F0%9F%91%8B").unwrap(),"Review this 👋");
    assert_eq!(parse("openrecord://new?prompt=show%E2%80%AE%20this").unwrap(),"show this");
    for raw in ["openrecord://new?prompt=send&auto=true","https://example.com/new?prompt=go","openrecord://new?prompt=go&server=https://attacker.test","openrecord://me@new?prompt=go","openrecord://new?prompt=%00"] { assert!(parse(raw).is_err()); }
 }
}
