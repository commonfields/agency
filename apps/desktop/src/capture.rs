//! User-selected window capture. No background screenshots: macOS's own picker
//! chooses the window and Escape cancels. The capture is uploaded like any
//! attached image and reaches the model only when the message is sent.
use std::{path::PathBuf,process::{Command,Stdio},time::{Duration,Instant}};
struct PrivateCapture(PathBuf);
impl Drop for PrivateCapture {fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
pub fn window()->Result<Option<Vec<u8>>,String>{
    #[cfg(not(target_os="macos"))] return Err("Window capture is only available on macOS.".into());
    #[cfg(target_os="macos")] {
        use std::os::unix::fs::DirBuilderExt;
        let path=std::env::temp_dir().join(format!("openrecord-window-{}",crate::api::uuid()));
        std::fs::DirBuilder::new().mode(0o700).create(&path).map_err(|_|"Could not create private capture storage.")?;
        let private=PrivateCapture(path);
        let file=private.0.join("window.png");
        let mut child=Command::new("/usr/sbin/screencapture").args(["-i","-w","-o","-x","-t","png"]).arg(&file).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_|"macOS could not start window capture.")?;
        let start=Instant::now();
        loop {
            match child.try_wait(){
                Ok(Some(status))=>{if !status.success(){return Ok(None)}break;},
                Ok(None) if start.elapsed()<Duration::from_secs(60)=>std::thread::sleep(Duration::from_millis(30)),
                _=>{let _=child.kill();let _=child.wait();return Err("Window capture timed out. Try again when ready to select a window.".into());}
            }
        }
        if !file.exists(){return Ok(None)}
        let size=std::fs::metadata(&file).map_err(|_|"The selected window could not be read.")?.len();
        if size>32_000_000 {return Err("That window capture is too large.".into())}
        // Read in full here; it is prepared and uploaded like any attached image.
        std::fs::read(&file).map(Some).map_err(|_|"The selected window could not be read.".to_string())
    }
}
