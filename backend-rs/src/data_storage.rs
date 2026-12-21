use crate::{
    storage::OwnedLock,
    util::{self, Error, Result, error},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    ffi::{CString, OsStr},
    fs::{self, File, OpenOptions},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    },
    path::{Component, Path, PathBuf},
};

pub const CATEGORIES: [&str; 5] = ["history", "health", "icons", "backups", "settings"];
pub const OPERATIONS_FILE: &str = ".storage-operations.json";
const FLAGS: i32 = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
fn canonical_root(path: &Path) -> Result<PathBuf> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut normalized = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::ParentDir => {
                normalized.pop();
            }
            Component::CurDir => (),
            other => normalized.push(other.as_os_str()),
        }
    }
    let name = normalized
        .file_name()
        .ok_or_else(|| Error("Plugin storage root must be a dedicated directory".into()))?
        .to_owned();
    let mut parent = normalized.parent().unwrap().to_path_buf();
    let mut missing = Vec::new();
    loop {
        match fs::canonicalize(&parent) {
            Ok(real) => {
                let mut result = real;
                for part in missing.into_iter().rev() {
                    result.push(part);
                }
                return Ok(result.join(name));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                missing.push(
                    parent
                        .file_name()
                        .ok_or_else(|| Error("Cannot resolve plugin storage parent".into()))?
                        .to_owned(),
                );
                parent.pop();
            }
            Err(e) => return Err(e.into()),
        }
    }
}
fn cstring(value: &OsStr) -> Result<CString> {
    CString::new(value.as_bytes()).map_err(|_| Error("NUL in storage path".into()))
}
fn child_dir(parent: &File, name: &OsStr) -> Result<File> {
    let name = cstring(name)?;
    // SAFETY: parent remains open and name is NUL-terminated; the returned descriptor is uniquely owned.
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), FLAGS) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
fn info(parent: &File, name: &OsStr) -> Result<libc::stat> {
    let name = cstring(name)?;
    let mut value = std::mem::MaybeUninit::uninit();
    // SAFETY: value is writable and read only after successful fstatat; no symlink is followed.
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            value.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(unsafe { value.assume_init() })
}
fn unlink(parent: &File, name: &OsStr, directory: bool) -> Result<()> {
    let name = cstring(name)?;
    if unsafe {
        libc::unlinkat(
            parent.as_raw_fd(),
            name.as_ptr(),
            if directory { libc::AT_REMOVEDIR } else { 0 },
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
fn mount_id(file: &File) -> Result<u64> {
    #[cfg(all(test, feature = "fixture"))]
    {
        crate::parity_tests::checkpoint("mount_identity")?;
        if fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))?
            .file_name()
            .is_some_and(|name| name == "mounted")
            && crate::parity_tests::checkpoint("mount_changed").is_err()
        {
            return error("Mounted subdirectories are outside plugin storage management");
        }
    }
    for line in fs::read_to_string(format!("/proc/self/fdinfo/{}", file.as_raw_fd()))?.lines() {
        if let Some(value) = line.strip_prefix("mnt_id:") {
            return value
                .trim()
                .parse()
                .map_err(|_| Error("Cannot verify plugin storage mount boundary".into()));
        }
    }
    error("Cannot verify plugin storage mount boundary")
}
fn missing(error: &Error) -> bool {
    error.0.contains("No such file or directory")
}
pub fn category(parts: &[String], settings: bool) -> &'static str {
    if settings {
        return "settings";
    }
    if parts.len() == 1 {
        for (name, category) in [
            ("timeline.sqlite3", "history"),
            ("battery-health.sqlite3", "health"),
            ("game-icons.sqlite3", "icons"),
        ] {
            if ["", "-journal", "-wal", "-shm"]
                .iter()
                .any(|suffix| parts[0] == format!("{name}{suffix}"))
            {
                return category;
            }
        }
    }
    if let Some(first) = parts.first() {
        let backup = first
            .strip_prefix("timeline.pre-typed-")
            .and_then(|v| v.split_once(".sqlite3"))
            .is_some_and(|(number, suffix)| {
                !number.is_empty()
                    && number.bytes().all(|b| b.is_ascii_digit())
                    && ["", "-journal", "-wal", "-shm"].contains(&suffix)
            });
        if first.starts_with(".history-compact-") || first.starts_with(".history-reset-") {
            return "history";
        }
        if backup || first.starts_with(".typed-migration-") {
            return "backups";
        }
    }
    "settings"
}
pub struct DataStorage {
    pub runtime: PathBuf,
    pub settings: Option<PathBuf>,
}
impl DataStorage {
    pub fn new(runtime: &Path, settings: Option<&Path>) -> Result<Self> {
        let runtime = canonical_root(runtime)?;
        let settings = settings.map(canonical_root).transpose()?;
        if settings
            .as_ref()
            .is_some_and(|s| s.starts_with(&runtime) || runtime.starts_with(s))
        {
            return error("Plugin data and settings directories must be separate");
        }
        Ok(Self { runtime, settings })
    }
    fn walk(
        &self,
        root: &Path,
        settings: bool,
        visit: &mut dyn FnMut(&File, &OsStr, &str, &libc::stat) -> Result<()>,
        remove: &BTreeSet<&str>,
        seen: &mut BTreeSet<(u64, u64)>,
    ) -> Result<()> {
        let directory = match OpenOptions::new().read(true).custom_flags(FLAGS).open(root) {
            Ok(fd) => fd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let boundary = mount_id(&directory)?;
        Self::walk_fd(&directory, &[], settings, boundary, visit, remove, seen)
    }
    fn walk_fd(
        directory: &File,
        prefix: &[String],
        settings: bool,
        boundary: u64,
        visit: &mut dyn FnMut(&File, &OsStr, &str, &libc::stat) -> Result<()>,
        remove: &BTreeSet<&str>,
        seen: &mut BTreeSet<(u64, u64)>,
    ) -> Result<()> {
        use std::os::unix::fs::MetadataExt;
        let directory_info = directory.metadata()?;
        if !seen.insert((directory_info.dev(), directory_info.ino())) {
            return error("Plugin storage directories overlap");
        }
        if mount_id(directory)? != boundary {
            return error("Mounted subdirectories are outside plugin storage management");
        }
        let mut entries = fs::read_dir(format!("/proc/self/fd/{}", directory.as_raw_fd()))?
            .map(|entry| entry.map(|e| e.file_name()))
            .collect::<std::io::Result<Vec<_>>>()?;
        entries.sort();
        for name in entries {
            let mut parts = prefix.to_vec();
            parts.push(name.to_string_lossy().into_owned());
            if !settings
                && (parts == ["timeline.lock"]
                    || parts == ["sailing", "owner.lock"]
                    || parts == ["sailing", "hardware.lock"])
            {
                continue;
            }
            if !remove.is_empty()
                && !settings
                && parts.len() == 1
                && (parts[0] == OPERATIONS_FILE
                    || parts[0].starts_with(&format!("{OPERATIONS_FILE}.")))
            {
                continue;
            }
            let result = (|| {
                let stat = info(directory, &name)?;
                let kind = stat.st_mode & libc::S_IFMT;
                if kind == libc::S_IFDIR {
                    let child = child_dir(directory, &name)?;
                    Self::walk_fd(&child, &parts, settings, boundary, visit, remove, seen)?;
                    if remove.contains(category(&parts, settings)) {
                        if let Err(e) = unlink(directory, &name, true) {
                            if !e.0.contains("Directory not empty") && !e.0.contains("File exists")
                            {
                                return Err(e);
                            }
                        }
                    }
                } else if kind == libc::S_IFREG || kind == libc::S_IFLNK {
                    visit(directory, &name, category(&parts, settings), &stat)?;
                }
                Ok(())
            })();
            if let Err(e) = result {
                if !missing(&e) {
                    return Err(e);
                }
            }
        }
        Ok(())
    }
    fn roots(
        &self,
        visit: &mut dyn FnMut(&File, &OsStr, &str, &libc::stat) -> Result<()>,
        remove: &BTreeSet<&str>,
    ) -> Result<()> {
        let mut seen = BTreeSet::new();
        self.walk(&self.runtime, false, visit, remove, &mut seen)?;
        if let Some(settings) = &self.settings {
            self.walk(settings, true, visit, remove, &mut seen)?;
        }
        Ok(())
    }
    pub fn usage(&self, now: f64) -> Result<Value> {
        let mut sizes = [0u64; 5];
        let mut counts = [0u64; 5];
        self.roots(
            &mut |_, _, category, info| {
                let index = CATEGORIES.iter().position(|c| *c == category).unwrap();
                sizes[index] += info.st_size.max(0) as u64;
                counts[index] += 1;
                Ok(())
            },
            &BTreeSet::new(),
        )?;
        let total: u64 = sizes.iter().sum();
        let categories:Vec<_>=CATEGORIES.iter().enumerate().map(|(i,id)|json!({"id":id,"bytes":sizes[i],"files":counts[i],"percent":if total>0{sizes[i] as f64*100.0/total as f64}else{0.0}})).collect();
        Ok(json!({"total_bytes":total,"categories":categories,"observed_at":now}))
    }
    pub fn preflight(&self, categories: &BTreeSet<&str>) -> Result<()> {
        if categories.is_empty() || !categories.iter().all(|c| CATEGORIES.contains(c)) {
            return error("Unknown storage category");
        }
        self.roots(
            &mut |_, _, category, info| {
                if categories.contains(category) && info.st_mode & libc::S_IFMT == libc::S_IFLNK {
                    return error("Refusing to clear linked plugin data");
                }
                Ok(())
            },
            &BTreeSet::new(),
        )
    }
    pub fn clear(&self, categories: &BTreeSet<&str>) -> Result<u64> {
        self.preflight(categories)?;
        let mut removed = 0;
        self.roots(
            &mut |directory, name, category, info| {
                if categories.contains(category) {
                    if info.st_mode & libc::S_IFMT != libc::S_IFREG {
                        return error("Refusing to clear linked plugin data");
                    }
                    unlink(directory, name, false)?;
                    removed += info.st_size.max(0) as u64;
                    #[cfg(all(test, feature = "fixture"))]
                    if category == "health" {
                        crate::parity_tests::checkpoint("clear_after_health")?;
                    }
                }
                Ok(())
            },
            categories,
        )?;
        Ok(removed)
    }
    fn sailing_dir(&self) -> Result<Option<File>> {
        let root = match OpenOptions::new()
            .read(true)
            .custom_flags(FLAGS)
            .open(&self.runtime)
        {
            Ok(root) => root,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        match child_dir(&root, OsStr::new("sailing")) {
            Ok(fd) => Ok(Some(fd)),
            Err(e) if missing(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }
    pub fn settings_guard(&self) -> Result<Option<OwnedLock>> {
        let Some(directory) = self.sailing_dir()? else {
            return Ok(None);
        };
        OwnedLock::acquire(Path::new(&format!(
            "/proc/self/fd/{}/owner.lock",
            directory.as_raw_fd()
        )))
        .map(Some)
        .map_err(|_| Error("Charge-control settings are in use".into()))
    }
    pub fn ensure_charge_inactive(&self) -> Result<()> {
        let Some(directory) = self.sailing_dir()? else {
            return Ok(());
        };
        let path = PathBuf::from(format!(
            "/proc/self/fd/{}/recovery.json",
            directory.as_raw_fd()
        ));
        let recovery = match util::bounded_json(&path, 65536) {
            Ok(value) => value,
            Err(e) if missing(&e) => return Ok(()),
            Err(e) => return Err(e),
        };
        if recovery["active"] != false {
            return error("Charge restoration is pending; settings retained");
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classification_is_scoped_and_backup_names_are_exact() {
        assert_eq!(category(&["timeline.sqlite3-wal".into()], false), "history");
        assert_eq!(
            category(&["nested".into(), "timeline.sqlite3".into()], false),
            "settings"
        );
        assert_eq!(
            category(&["timeline.pre-typed-12.sqlite3-shm".into()], false),
            "backups"
        );
        assert_eq!(
            category(&["timeline.pre-typed-x.sqlite3".into()], false),
            "settings"
        );
        assert_eq!(
            category(&[".typed-migration-1".into(), "old".into()], false),
            "backups"
        );
        assert_eq!(
            category(&[".history-compact-1".into(), "timeline.sqlite3".into()], false),
            "history"
        );
        assert_eq!(
            category(&[".history-reset-1".into(), "timeline.sqlite3".into()], false),
            "history"
        );
        assert_eq!(category(&["timeline.sqlite3".into()], true), "settings");
    }
}
