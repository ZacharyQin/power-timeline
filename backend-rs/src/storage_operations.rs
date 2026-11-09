use crate::{
    data_storage::{CATEGORIES, OPERATIONS_FILE},
    util::{self, Error, Result, array, error, text},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

pub const MAX_OPERATIONS: usize = 64;
pub struct StorageOperations {
    directory: File,
    records: Vec<(String, Value)>,
}
impl StorageOperations {
    pub fn new(root: &Path, now: f64) -> Result<Self> {
        fs::create_dir_all(root)?;
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(root)?;
        let mut result = Self {
            directory,
            records: Vec::new(),
        };
        let data = match util::bounded_json(&result.path(), 262144) {
            Ok(data) => data,
            Err(e) if e.0.contains("No such file or directory") => return Ok(result),
            Err(e) => return Err(e),
        };
        if data["version"] != 1 || !data["operations"].is_array() {
            return error("Unsupported storage operation receipts");
        }
        let records = array(&data["operations"]);
        if records.len() > MAX_OPERATIONS {
            return error("Too many storage operation receipts");
        }
        for record in records {
            let key = util::canonical_uuid(
                record["operation_id"]
                    .as_str()
                    .ok_or_else(|| Error("Invalid storage operation receipt".into()))?,
            )?;
            if !(CATEGORIES.contains(&text(&record["category"])) || record["category"] == "all")
                || !["pending", "completed", "partial", "failed", "interrupted"]
                    .contains(&text(&record["state"]))
                || !record["categories"].is_array()
                || !record["completed_categories"].is_array()
                || !array(&record["categories"])
                    .iter()
                    .chain(array(&record["completed_categories"]))
                    .all(|v| CATEGORIES.contains(&text(v)))
            {
                return error("Invalid storage operation receipt");
            }
            let mut record = record.clone();
            if record["state"] == "pending" {
                record["state"] = json!("interrupted");
                record["error"] = json!("Previous storage operation was interrupted");
                record["finished_at"] = json!(now);
            }
            if let Some((_, previous)) = result.records.iter_mut().find(|(id, _)| *id == key) {
                *previous = record;
            } else {
                result.records.push((key, record));
            }
        }
        Ok(result)
    }
    fn path(&self) -> PathBuf {
        PathBuf::from(format!(
            "/proc/self/fd/{}/{OPERATIONS_FILE}",
            self.directory.as_raw_fd()
        ))
    }
    fn save(&self) -> Result<()> {
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("receipt_save")?;
        util::atomic_json(
            &self.path(),
            &json!({"version":1,"operations":self.records.iter().map(|(_,r)|r).collect::<Vec<_>>()}),
        )
    }
    pub fn get(&self, id: &str) -> Option<Value> {
        self.records
            .iter()
            .find(|(key, _)| key == id)
            .map(|(_, r)| r.clone())
    }
    pub fn begin(&mut self, id: &str, category: &str, now: f64) -> Result<()> {
        if self.get(id).is_some() {
            return error("Storage operation already exists");
        }
        if self.records.len() >= MAX_OPERATIONS {
            let oldest = self
                .records
                .iter()
                .position(|(_, r)| r["state"] != "pending")
                .ok_or_else(|| Error("Too many pending storage operations".into()))?;
            self.records.remove(oldest);
        }
        self.records.push((id.into(),json!({"operation_id":id,"category":category,"state":"pending","categories":[],"completed_categories":[],"error":null,"created_at":now,"finished_at":null})));
        self.save()
    }
    fn add(&mut self, id: &str, field: &str, categories: &BTreeSet<&str>) -> Result<()> {
        let record = &mut self
            .records
            .iter_mut()
            .find(|(key, _)| key == id)
            .ok_or_else(|| Error("Storage operation does not exist".into()))?
            .1;
        let mut values: BTreeSet<String> = array(&record[field])
            .iter()
            .map(|v| text(v).to_string())
            .collect();
        values.extend(categories.iter().map(|c| c.to_string()));
        record[field] = json!(values);
        self.save()
    }
    pub fn affect(&mut self, id: &str, categories: &BTreeSet<&str>) -> Result<()> {
        self.add(id, "categories", categories)
    }
    pub fn completed(&mut self, id: &str, categories: &BTreeSet<&str>) -> Result<()> {
        self.add(id, "completed_categories", categories)
    }
    pub fn finish(&mut self, id: &str, failure: Option<&str>, now: f64) -> Result<Value> {
        let record = &mut self
            .records
            .iter_mut()
            .find(|(key, _)| key == id)
            .ok_or_else(|| Error("Storage operation does not exist".into()))?
            .1;
        record["state"] = json!(if failure.is_some() {
            if array(&record["categories"]).is_empty() {
                "failed"
            } else {
                "partial"
            }
        } else {
            "completed"
        });
        record["error"] = json!(failure.map(|s| s.chars().take(512).collect::<String>()));
        record["finished_at"] = json!(now);
        self.save()?;
        Ok(self.get(id).unwrap())
    }
}
