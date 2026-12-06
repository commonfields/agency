//! Explicit local browser session copies. Values never enter chat or diagnostic messages.
use crate::api::{ApiError, ApiResult};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[derive(Clone, Copy)]
pub enum Source {
    Chrome,
    Edge,
    Brave,
    Firefox,
}
impl Source {
    fn description(self) -> (&'static str, &'static str, &'static str, &'static str) {
        match self {
            Self::Chrome => ("Chrome", "Google/Chrome", "Google Chrome", "Chrome"),
            Self::Edge => ("Edge", "Microsoft Edge", "Microsoft Edge", "Microsoft Edge"),
            Self::Brave => (
                "Brave",
                "BraveSoftware/Brave-Browser",
                "Brave Browser",
                "Brave",
            ),
            Self::Firefox => ("Firefox", "Firefox/Profiles", "firefox", ""),
        }
    }
}
#[derive(Clone)]
pub struct Profile {
    pub label: String,
    source: Source,
    path: PathBuf,
}
pub(crate) fn fixture_profile() -> Profile {
    Profile {
        label: "Chrome · Default".into(),
        source: Source::Chrome,
        path: PathBuf::from("/nonexistent/openrecord-fixture/Cookies"),
    }
}
fn fail(message: &str) -> ApiError {
    ApiError::Decode(message.into())
}
pub fn profiles() -> Vec<Profile> {
    if !cfg!(target_os = "macos") {
        return vec![];
    }
    let Some(home) = std::env::var_os("HOME") else {
        return vec![];
    };
    let base = PathBuf::from(home).join("Library/Application Support");
    let mut result = vec![];
    for source in [Source::Chrome, Source::Edge, Source::Brave, Source::Firefox] {
        let (name, relative, _, _) = source.description();
        let Ok(entries) = std::fs::read_dir(base.join(relative)) else {
            continue;
        };
        for entry in entries.flatten().take(100) {
            if !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let profile = entry.file_name().to_string_lossy().into_owned();
            if !matches!(source, Source::Firefox)
                && profile != "Default"
                && !profile.starts_with("Profile ")
            {
                continue;
            }
            let mut path = entry.path().join(if matches!(source, Source::Firefox) {
                "cookies.sqlite"
            } else {
                "Network/Cookies"
            });
            if !path.is_file() && !matches!(source, Source::Firefox) {
                path = entry.path().join("Cookies");
            }
            if std::fs::symlink_metadata(&path)
                .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
            {
                result.push(Profile {
                    label: format!("{name} · {profile}"),
                    source,
                    path,
                });
            }
        }
    }
    result.sort_by(|a, b| a.label.cmp(&b.label));
    result.truncate(40);
    result
}
#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn or_cookie_key(
        service: *const std::ffi::c_char,
        account: *const std::ffi::c_char,
        key: *mut u8,
    ) -> i32;
    fn or_cookie_decrypt(
        key: *const u8,
        encrypted: *const u8,
        len: usize,
        host: *const std::ffi::c_char,
        version: i32,
        out: *mut u8,
        capacity: usize,
    ) -> isize;
}
struct Key([u8; 16]);
impl Drop for Key {
    fn drop(&mut self) {
        for byte in &mut self.0 {
            unsafe { std::ptr::write_volatile(byte, 0) }
        }
    }
}
fn key_for(source: Source) -> ApiResult<Key> {
    #[cfg(target_os = "macos")]
    {
        let account = source.description().3;
        let service = std::ffi::CString::new(format!("{account} Safe Storage")).unwrap();
        let account = std::ffi::CString::new(account).unwrap();
        let mut key = Key([0; 16]);
        if unsafe { or_cookie_key(service.as_ptr(), account.as_ptr(), key.0.as_mut_ptr()) } != 0 {
            return Err(fail(
                "Keychain access was not granted or this browser’s key is unavailable. No cookies were imported.",
            ));
        }
        Ok(key)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = source;
        Err(fail("Browser imports are available on macOS."))
    }
}
fn decrypt(key: &Key, hex: &str, host: &str, version: i32) -> ApiResult<String> {
    if !hex.is_ascii() || hex.len() > 16384 || hex.len() % 2 != 0 {
        return Err(fail(
            "A browser cookie could not be decoded. No cookies were imported.",
        ));
    }
    let encrypted: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
        .collect::<Result<_, _>>()
        .map_err(|_| fail("Cookie encryption is unsupported."))?;
    #[cfg(target_os = "macos")]
    {
        let host = std::ffi::CString::new(host).map_err(|_| fail("Cookie domain is invalid."))?;
        let mut out = vec![0u8; encrypted.len() + 16];
        let len = unsafe {
            or_cookie_decrypt(
                key.0.as_ptr(),
                encrypted.as_ptr(),
                encrypted.len(),
                host.as_ptr(),
                version,
                out.as_mut_ptr(),
                out.len(),
            )
        };
        if len < 0 {
            return Err(fail(
                "This browser’s cookie encryption could not be read. No cookies were imported.",
            ));
        }
        out.truncate(len as usize);
        String::from_utf8(out)
            .map_err(|_| fail("A cookie is not valid text. No cookies were imported."))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (key, encrypted, host, version);
        Err(fail("Browser imports are available on macOS."))
    }
}
struct Snapshot(PathBuf);
impl Drop for Snapshot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn source_metadata(path: &Path) -> Option<std::fs::Metadata> {
    std::fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file() && !m.file_type().is_symlink())
}
fn quiet_journals(path: &Path) -> bool {
    ["-wal", "-journal"].iter().all(|suffix| {
        let journal = path.with_file_name(format!(
            "{}{suffix}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
        match std::fs::symlink_metadata(journal) {
            Ok(metadata) => {
                metadata.is_file() && !metadata.file_type().is_symlink() && metadata.len() == 0
            }
            Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        }
    })
}
fn snapshot(path: &Path) -> ApiResult<Snapshot> {
    #[cfg(unix)]
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let error = || {
        fail(
            "Close the source browser and try again. Its cookie database could not be copied safely.",
        )
    };
    if !quiet_journals(path) {
        return Err(error());
    }
    let dir =
        std::env::temp_dir().join(format!("openrecord-browser-import-{}", crate::api::uuid()));
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(&dir).map_err(|_| error())?;
    let guard = Snapshot(dir);
    let mut source = std::fs::OpenOptions::new();
    source.read(true);
    #[cfg(unix)]
    source.custom_flags(libc::O_NOFOLLOW);
    let source = source.open(path).map_err(|_| error())?;
    let metadata = source.metadata().map_err(|_| error())?;
    if !metadata.is_file() || metadata.len() > 100_000_000 {
        return Err(error());
    }
    let mut target = std::fs::OpenOptions::new();
    target.write(true).create_new(true);
    #[cfg(unix)]
    target.mode(0o600);
    let mut target = target
        .open(guard.0.join("cookies.sqlite"))
        .map_err(|_| error())?;
    std::io::copy(&mut source.take(100_000_001), &mut target).map_err(|_| error())?;
    target.flush().map_err(|_| error())?;
    let after = source_metadata(path).ok_or_else(error)?;
    if after.len() != metadata.len()
        || after.modified().ok() != metadata.modified().ok()
        || !quiet_journals(path)
    {
        return Err(error());
    }
    Ok(guard)
}
fn query(path: &Path, sql: &str) -> ApiResult<Value> {
    let output = Command::new("/usr/bin/sqlite3")
        .args(["-readonly", "-cmd", ".timeout 1000"])
        .arg(path)
        .arg(sql)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| fail("The local database reader is unavailable."))?;
    if !output.status.success() || output.stdout.len() > 1_000_000 {
        return Err(fail(
            "This browser’s database format is unsupported. No cookies were imported.",
        ));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| fail("The cookie database returned an invalid result."))
}
pub fn read(profile: &Profile, origin: &str) -> ApiResult<Value> {
    let url = url::Url::parse(origin).map_err(|_| fail("Open an HTTPS website first."))?;
    let host = url
        .host_str()
        .filter(|h| {
            h.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        })
        .ok_or_else(|| fail("This website cannot import browser sessions."))?;
    if url.scheme() != "https" || url.origin().ascii_serialization() != origin {
        return Err(fail("Open an HTTPS website first."));
    }
    // No shell, SQL identifier or browser path is accepted from the remote server.
    let process = profile.source.description().2;
    let running = Command::new("/usr/bin/pgrep")
        .args(["-x", process])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| fail("The source browser’s state could not be checked."))?;
    if running.success() {
        return Err(fail(
            "Close the source browser before copying its sign-in cookies.",
        ));
    }
    if running.code() != Some(1) {
        return Err(fail("The source browser’s state could not be checked."));
    }
    read_database(profile.source, &profile.path, host)
}
fn read_database(source: Source, path: &Path, host: &str) -> ApiResult<Value> {
    let data = snapshot(path)?;
    let chromium = !matches!(source, Source::Firefox);
    let rows = if chromium {
        query(
            &data.0.join("cookies.sqlite"),
            &format!(
                "SELECT coalesce(json_group_array(json_object('domain',host_key,'name',name,'value',value,'encrypted',hex(encrypted_value),'path',path,'session',expires_utc=0,'expires',expires_utc/1000000-11644473600,'secure',is_secure,'httpOnly',is_httponly,'sameSite',samesite)),'[]') FROM (SELECT * FROM cookies WHERE host_key IN ('{host}','.{host}') AND top_frame_site_key='' LIMIT 101);"
            ),
        )?
    } else {
        query(
            &data.0.join("cookies.sqlite"),
            &format!(
                "SELECT coalesce(json_group_array(json_object('domain',host,'name',name,'value',value,'path',path,'session',expiry=0,'expires',expiry,'secure',isSecure,'httpOnly',isHttpOnly,'sameSite',sameSite)),'[]') FROM (SELECT * FROM moz_cookies WHERE host IN ('{host}','.{host}') AND originAttributes='' LIMIT 101);"
            ),
        )?
    };
    let rows = rows
        .as_array()
        .ok_or_else(|| fail("The cookie database returned an invalid result."))?;
    if rows.len() > 100 {
        return Err(fail("This site has too many cookies for one import."));
    }
    let now = crate::format::now() as f64;
    let version = if chromium {
        query(
            &data.0.join("cookies.sqlite"),
            "SELECT json_quote(value) FROM meta WHERE key='version';",
        )?
        .as_str()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| fail("Unknown browser database version."))?
    } else {
        query(&data.0.join("cookies.sqlite"), "PRAGMA user_version;")?
            .as_i64()
            .unwrap_or(0)
    };
    let version = i32::try_from(version)
        .ok()
        .filter(|version| *version >= 0)
        .ok_or_else(|| fail("Unknown browser database version."))?;
    let key = if chromium
        && rows
            .iter()
            .any(|v| v["encrypted"].as_str().is_some_and(|v| !v.is_empty()))
    {
        Some(key_for(source)?)
    } else {
        None
    };
    let mut cookies = vec![];
    for row in rows {
        let mut expires = row["expires"]
            .as_f64()
            .ok_or_else(|| fail("A cookie expiry is invalid."))?;
        if !chromium && version >= 16 {
            expires /= 1000.0;
        }
        if row["session"].as_i64() == Some(1) {
            expires = -1.0;
        } else if expires <= now {
            continue;
        }
        let domain = row["domain"]
            .as_str()
            .ok_or_else(|| fail("Cookie domain is invalid."))?;
        let plain = || {
            row["value"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| fail("A cookie value is invalid. Nothing was imported."))
        };
        let value = if let Some(key) = &key {
            let encrypted = row["encrypted"]
                .as_str()
                .ok_or_else(|| fail("Cookie encryption is invalid."))?;
            if encrypted.is_empty() {
                plain()?
            } else {
                decrypt(key, encrypted, domain, version)?
            }
        } else {
            plain()?
        };
        let flag = |field: &str| {
            row[field]
                .as_i64()
                .filter(|value| *value == 0 || *value == 1)
                .map(|value| value == 1)
                .ok_or_else(|| fail("A cookie security flag is invalid. Nothing was imported."))
        };
        let mut cookie = json!({"domain":domain,"name":row["name"],"value":value,"path":row["path"],"expires":expires,"secure":flag("secure")?,"httpOnly":flag("httpOnly")?});
        // Unknown SameSite is omitted, never widened to cross-site access.
        if let Some(same) = match row["sameSite"].as_i64() {
            Some(0) if chromium => Some("None"),
            Some(1) => Some("Lax"),
            Some(2) => Some("Strict"),
            _ => None,
        } {
            cookie["sameSite"] = json!(same);
        }
        cookies.push(cookie);
    }
    if cookies.is_empty() {
        return Err(fail(
            "No unexpired sign-in cookies for this exact hostname were found. Sign in directly in Agent browser instead.",
        ));
    }
    let result = json!(cookies);
    if result.to_string().len() > 20000 {
        return Err(fail("This site’s cookies exceed the import limit."));
    }
    Ok(result)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn copies_a_closed_database_privately_and_removes_the_snapshot() {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("openrecord-import-test-{}", crate::api::uuid()));
        std::fs::create_dir(&dir).unwrap();
        let source = dir.join("cookies.sqlite");
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&source)
                .arg("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES('TEST-private');")
                .status()
                .unwrap()
                .success()
        );
        let copied = snapshot(&source).unwrap();
        let temporary = copied.0.clone();
        assert_eq!(
            query(
                &temporary.join("cookies.sqlite"),
                "SELECT json_group_array(value) FROM sample;"
            )
            .unwrap(),
            json!(["TEST-private"])
        );
        assert_eq!(
            std::fs::metadata(&temporary).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(temporary.join("cookies.sqlite"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        drop(copied);
        assert!(!temporary.exists());
        std::fs::write(dir.join("cookies.sqlite-wal"), b"pending").unwrap();
        assert!(snapshot(&source).is_err());
        std::fs::remove_file(dir.join("cookies.sqlite-wal")).unwrap();
        std::fs::write(dir.join("cookies.sqlite-journal"), b"pending rollback").unwrap();
        assert!(snapshot(&source).is_err());
        std::fs::remove_file(dir.join("cookies.sqlite-journal")).unwrap();
        std::fs::write(dir.join("empty-wal"), b"").unwrap();
        std::os::unix::fs::symlink(dir.join("empty-wal"), dir.join("cookies.sqlite-wal")).unwrap();
        assert!(snapshot(&source).is_err());
        std::fs::remove_file(dir.join("cookies.sqlite-wal")).unwrap();
        std::os::unix::fs::symlink(&source, dir.join("linked.sqlite")).unwrap();
        assert!(snapshot(&dir.join("linked.sqlite")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn reads_chromium_plain_cookies_without_reviving_expired_or_partitioned_rows() {
        let dir =
            std::env::temp_dir().join(format!("openrecord-import-chrome-{}", crate::api::uuid()));
        std::fs::create_dir(&dir).unwrap();
        let db = dir.join("cookies.sqlite");
        let sql = "CREATE TABLE meta(key TEXT,value TEXT); INSERT INTO meta VALUES('version','24'); CREATE TABLE cookies(host_key TEXT,name TEXT,value TEXT,encrypted_value BLOB,path TEXT,expires_utc INTEGER,is_secure INTEGER,is_httponly INTEGER,samesite INTEGER,top_frame_site_key TEXT); INSERT INTO cookies VALUES('.example.com','session','TEST-private',X'','/',0,1,1,1,''),('.example.com','expired','TEST-old',X'','/',1,1,1,1,''),('.example.com','partition','TEST-partition',X'','/',0,1,1,1,'https://other.test');";
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&db)
                .arg(sql)
                .status()
                .unwrap()
                .success()
        );
        let cookies = read_database(Source::Chrome, &db, "example.com").unwrap();
        assert_eq!(cookies.as_array().unwrap().len(), 1);
        assert_eq!(cookies[0]["expires"], -1.0);
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&db)
                .arg("UPDATE meta SET value='bad' WHERE key='version';")
                .status()
                .unwrap()
                .success()
        );
        assert!(read_database(Source::Chrome, &db, "example.com").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn reads_firefox_expiry_and_flags_without_importing_other_hosts_or_containers() {
        let dir =
            std::env::temp_dir().join(format!("openrecord-import-firefox-{}", crate::api::uuid()));
        std::fs::create_dir(&dir).unwrap();
        let db = dir.join("cookies.sqlite");
        let future = (crate::format::now() + 3600) * 1000;
        let sql = format!(
            "PRAGMA user_version=16; CREATE TABLE moz_cookies(host TEXT,name TEXT,value TEXT,path TEXT,expiry INTEGER,isSecure INTEGER,isHttpOnly INTEGER,sameSite INTEGER,originAttributes TEXT); INSERT INTO moz_cookies VALUES('.example.com','session','TEST-private','/',{future},1,1,1,''),('.example.com','expired','TEST-old','/',1,1,1,1,''),('.foreign.test','foreign','TEST-other','/',{future},1,1,1,''),('.example.com','container','TEST-container','/',{future},1,1,1,'userContextId=1');"
        );
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&db)
                .arg(sql)
                .status()
                .unwrap()
                .success()
        );
        let cookies = read_database(Source::Firefox, &db, "example.com").unwrap();
        assert_eq!(cookies.as_array().unwrap().len(), 1);
        assert_eq!(cookies[0]["expires"], json!(future as f64 / 1000.0));
        assert_eq!(cookies[0]["httpOnly"], true);
        assert_eq!(cookies[0]["sameSite"], "Lax");
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&db)
                .arg("UPDATE moz_cookies SET isHttpOnly=2 WHERE name='session';")
                .status()
                .unwrap()
                .success()
        );
        assert!(read_database(Source::Firefox, &db, "example.com").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    #[cfg(target_os = "macos")]
    fn decrypts_only_the_bound_host_and_supported_encryption_without_keychain_access() {
        let encrypted = "7631304596f0a00af2572ae5d1b60fe5d886f37bb6229d554dc05e8e34a33a9ea7af67c7ddac4d8f6cd166cc4eec5cbe040c111251e34f885a7ce77178c8b100c499cf";
        assert_eq!(
            decrypt(&Key([7; 16]), encrypted, ".example.com", 24).unwrap(),
            "TEST-imported-session"
        );
        assert!(decrypt(&Key([7; 16]), encrypted, ".foreign.test", 24).is_err());
        assert!(decrypt(&Key([8; 16]), encrypted, ".example.com", 24).is_err());
        assert!(
            decrypt(
                &Key([7; 16]),
                &encrypted.replacen("763130", "763230", 1),
                ".example.com",
                24
            )
            .is_err()
        );
    }
}
