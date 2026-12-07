//! Notification Center boundary. Notification bodies never include chat data.
#[cfg(target_os="macos")]
unsafe extern "C" { fn or_notifications_enable(); fn or_notifications_status()->i32; fn or_notify(identity:*const std::ffi::c_char,needs_input:i32); }
pub fn enable() { #[cfg(target_os="macos")] unsafe { or_notifications_enable(); } }
pub fn status()-> &'static str {
    #[cfg(target_os="macos")]
    return match unsafe { or_notifications_status() } { 1=>"Allowed by macOS",2=>"Blocked by macOS. Enable OpenRecord in System Settings → Notifications.",3=>"macOS could not enable notifications. Check System Settings → Notifications.",_=>"macOS will ask for permission when enabled. Existing system settings also apply." };
    #[cfg(not(target_os="macos"))] "Mac notifications are unavailable on this platform."
}
pub fn send(identity:&str,needs_input:bool) {
    if rune::tooling::headless_run().is_some() { return; }
    #[cfg(target_os="macos")]
    if let Ok(id)=std::ffi::CString::new(identity) { unsafe { or_notify(id.as_ptr(),needs_input as i32); } }
}
