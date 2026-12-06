//! Configurable command bindings. A missing override inherits the default;
//! an explicit None unassigns it. Text-entry keys without modifiers stay free.
use serde::{Deserialize, Serialize};
use rune::{Key, KeyEvent};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command { Settings, Sidebar, NewChat, Refresh, Agent, Workspace, Find, SidePanel, ZoomIn, ZoomOut, ZoomReset }
pub const COMMANDS: &[Command] = &[Command::Settings,Command::Sidebar,Command::NewChat,Command::Refresh,Command::Agent,Command::Workspace,Command::Find,Command::SidePanel,Command::ZoomIn,Command::ZoomOut,Command::ZoomReset];
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Binding { pub key: String, pub cmd: bool, pub ctrl: bool, pub alt: bool, pub shift: bool }
impl Binding {
    pub fn from_event(e: &KeyEvent) -> Option<Self> {
        let Key::Text(key) = &e.key else { return None };
        if key.chars().count()!=1 || !(e.mods.cmd || e.mods.ctrl || e.mods.alt) { return None; }
        Some(Self { key: key.to_lowercase(),cmd:e.mods.cmd,ctrl:e.mods.ctrl,alt:e.mods.alt,shift:e.mods.shift })
    }
    pub fn label(&self) -> String {
        format!("{}{}{}{}{}",if self.ctrl {"⌃"} else {""},if self.alt {"⌥"} else {""},if self.shift {"⇧"} else {""},if self.cmd {"⌘"} else {""},self.key.to_uppercase())
    }
}
impl Command {
    pub fn key(self) -> &'static str { match self { Self::Settings=>"settings",Self::Sidebar=>"sidebar",Self::NewChat=>"new_chat",Self::Refresh=>"refresh",Self::Agent=>"agent",Self::Workspace=>"workspace",Self::Find=>"find",Self::SidePanel=>"side_panel",Self::ZoomIn=>"zoom_in",Self::ZoomOut=>"zoom_out",Self::ZoomReset=>"zoom_reset" } }
    pub fn title(self) -> &'static str { match self { Self::Settings=>"Open settings",Self::Sidebar=>"Toggle sidebar",Self::NewChat=>"New chat",Self::Refresh=>"Refresh",Self::Agent=>"Agent",Self::Workspace=>"Workspace",Self::Find=>"Find",Self::SidePanel=>"Toggle side panel",Self::ZoomIn=>"Zoom in",Self::ZoomOut=>"Zoom out",Self::ZoomReset=>"Reset zoom" } }
    pub fn default_binding(self) -> Binding {
        Binding { key: match self { Self::Settings=>",",Self::Sidebar=>"b",Self::NewChat=>"n",Self::Refresh=>"r",Self::Agent=>"1",Self::Workspace=>"2",Self::Find=>"k",Self::SidePanel=>"b",Self::ZoomIn=>"=",Self::ZoomOut=>"-",Self::ZoomReset=>"0" }.into(),cmd:true,ctrl:false,alt: self==Self::SidePanel,shift:false }
    }
}
impl crate::prefs::Prefs {
    pub fn binding(&self,command: Command) -> Option<Binding> { self.shortcuts.get(command.key()).cloned().unwrap_or_else(||Some(command.default_binding())) }
    pub fn reset_shortcut(&mut self,command:Command)->Result<(),String> {
        let binding=command.default_binding();
        if let Some(other)=COMMANDS.iter().find(|c|**c!=command && self.binding(**c).as_ref()==Some(&binding)) {return Err(format!("{} already opens {}. Unassign it first.",binding.label(),other.title()));}
        self.shortcuts.remove(command.key());Ok(())
    }
    pub fn matches_command(&self,command: Command,event: &KeyEvent) -> bool { self.binding(command).is_some_and(|b| Binding::from_event(event).as_ref()==Some(&b)) }
}
impl crate::state::App {
    pub fn record_shortcut(&mut self,event: &KeyEvent) -> bool {
        let Some(command) = self.shortcut_recording else { return false };
        if event.key==Key::Escape { self.shortcut_recording=None; return true; }
        let Some(binding) = Binding::from_event(event) else { self.notice=Some("Use a single key with Command, Control, or Option. Escape cancels.".into()); return true };
        if let Some(other) = COMMANDS.iter().find(|c| **c!=command && self.prefs.binding(**c).as_ref()==Some(&binding)) {
            self.notice=Some(format!("{} already opens {}. Unassign it first.",binding.label(),other.title())); return true;
        }
        self.set_pref(|p| { p.shortcuts.insert(command.key().into(),Some(binding)); });
        self.shortcut_recording=None;
        true
    }
}
#[cfg(test)] mod tests {
    use super::*;
    #[test] fn overrides_unassign_and_reset_survive_serialization() {
        let mut p=crate::prefs::Prefs::default();
        assert_eq!(p.binding(Command::NewChat).unwrap().label(),"⌘N");
        p.shortcuts.insert("new_chat".into(),None);
        let json=serde_json::to_string(&p).unwrap();
        let mut p:crate::prefs::Prefs=serde_json::from_str(&json).unwrap();
        assert!(p.binding(Command::NewChat).is_none());
        p.reset_shortcut(Command::NewChat).unwrap();
        assert_eq!(p.binding(Command::NewChat).unwrap().label(),"⌘N");
    }
    #[test] fn reset_refuses_a_binding_already_assigned_elsewhere() {
        let mut p=crate::prefs::Prefs::default();
        p.shortcuts.insert("new_chat".into(),None);
        p.shortcuts.insert("refresh".into(),Some(Command::NewChat.default_binding()));
        assert!(p.reset_shortcut(Command::NewChat).is_err());
        assert!(p.binding(Command::NewChat).is_none());
    }

}
