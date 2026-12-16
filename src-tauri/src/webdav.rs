use reqwest::{Client, Method, StatusCode};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;

#[derive(Serialize, Clone, Debug)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: String,
    pub is_icloud_stub: bool,
}

#[derive(Clone)]
pub struct WebDavClient {
    client: Client,
    base_url: String,
    username: String,
    password: String,
}

impl WebDavClient {
    pub fn new(
        base_url: &str,
        username: &str,
        password: &str,
        allow_insecure: bool,
    ) -> Result<Self, String> {
        let client = Client::builder()
            .danger_accept_invalid_certs(allow_insecure)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            username: username.to_string(),
            password: password.to_string(),
        })
    }

    fn build_url(&self, rel_path: &str) -> String {
        let encoded = rel_path
            .trim_matches('/')
            .split('/')
            .filter(|s| !s.is_empty())
            .map(|seg| urlencoding::encode(seg).into_owned())
            .collect::<Vec<_>>()
            .join("/");

        if encoded.is_empty() {
            format!("{}/", self.base_url)
        } else {
            format!("{}/{}", self.base_url, encoded)
        }
    }

    pub async fn download_bytes(&self, rel_path: &str) -> Result<Vec<u8>, String> {
        let url = self.build_url(rel_path);
        let resp = self
            .client
            .get(&url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| format!("GET error ({rel_path}): {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("GET failed ({rel_path}): HTTP {}", resp.status()));
        }
        resp.bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| format!("Failed to read body ({rel_path}): {e}"))
    }

    pub async fn upload_bytes(&self, data: Vec<u8>, rel_path: &str) -> Result<(), String> {
        let url = self.build_url(rel_path);
        let resp = self
            .client
            .put(&url)
            .basic_auth(&self.username, Some(&self.password))
            .body(data)
            .send()
            .await
            .map_err(|e| format!("PUT error ({rel_path}): {e}"))?;

        if resp.status().is_success() {
            Ok(())
        } else {
            Err(format!("PUT failed ({rel_path}): HTTP {}", resp.status()))
        }
    }

    pub async fn download_file(&self, rel_path: &str, dest: &Path) -> Result<(), String> {
        let bytes = self.download_bytes(rel_path).await?;
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Failed to create temp dir: {e}"))?;
        }
        tokio::fs::write(dest, &bytes)
            .await
            .map_err(|e| format!("Failed to write temp file: {e}"))
    }

    pub async fn list_dir(&self, rel_path: &str) -> Result<Vec<FileEntry>, String> {
        let clean_req = rel_path.trim_matches('/');
        let url = if clean_req.is_empty() {
            format!("{}/", self.base_url)
        } else {
            format!("{}/", self.build_url(clean_req))
        };

        let resp = self
            .client
            .request(Method::from_bytes(b"PROPFIND").unwrap(), &url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Depth", "1")
            .send()
            .await
            .map_err(|e| format!("PROPFIND error: {e}"))?;

        if !resp.status().is_success() && resp.status() != StatusCode::MULTI_STATUS {
            return Err(format!("PROPFIND failed: HTTP {}", resp.status()));
        }

        let xml_text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read XML response: {e}"))?;

        let doc = roxmltree::Document::parse(&xml_text)
            .map_err(|e| format!("Failed to parse WebDAV XML: {e}"))?;

        let base_path = self
            .base_url
            .split("://")
            .nth(1)
            .and_then(|s| s.find('/').map(|i| &s[i..]))
            .unwrap_or("")
            .trim_end_matches('/');

        let mut entries = Vec::new();

        for node in doc.descendants().filter(|n| n.tag_name().name() == "response") {
            let href_raw = node
                .descendants()
                .find(|n| n.tag_name().name() == "href")
                .and_then(|n| n.text())
                .unwrap_or("");

            let decoded_href = urlencoding::decode(href_raw)
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| href_raw.to_string());

            let href_path = if let Some(rest) = decoded_href.split("://").nth(1) {
                rest.find('/').map(|i| &rest[i..]).unwrap_or("")
            } else {
                decoded_href.as_str()
            };

            let trimmed_href = href_path.trim_end_matches('/');
            let rel = trimmed_href
                .strip_prefix(base_path)
                .unwrap_or(trimmed_href)
                .trim_matches('/')
                .to_string();

            if rel == clean_req {
                continue;
            }

            let is_dir = node
                .descendants()
                .any(|n| n.tag_name().name() == "collection");

            let display_name = node
                .descendants()
                .find(|n| n.tag_name().name() == "displayname")
                .and_then(|n| n.text())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| rel.rsplit('/').next().unwrap_or(&rel).to_string());

            let size = node
                .descendants()
                .find(|n| n.tag_name().name() == "getcontentlength")
                .and_then(|n| n.text())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(0);

            let modified = node
                .descendants()
                .find(|n| n.tag_name().name() == "getlastmodified")
                .and_then(|n| n.text())
                .unwrap_or("-")
                .to_string();

            entries.push(FileEntry {
                name: display_name,
                path: rel,
                is_dir,
                size,
                modified,
                is_icloud_stub: false,
            });
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(entries)
    }

    pub async fn ensure_dir(
        &self,
        rel_dir: &str,
        created_cache: &mut HashSet<String>,
    ) -> Result<(), String> {
        let clean = rel_dir.trim_matches('/');
        if clean.is_empty() || created_cache.contains(clean) {
            return Ok(());
        }

        let mut acc = String::new();
        for part in clean.split('/').filter(|s| !s.is_empty()) {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(part);

            if created_cache.contains(&acc) {
                continue;
            }

            let url = format!("{}/", self.build_url(&acc));
            let resp = self
                .client
                .request(Method::from_bytes(b"MKCOL").unwrap(), &url)
                .basic_auth(&self.username, Some(&self.password))
                .send()
                .await
                .map_err(|e| format!("MKCOL error ({acc}): {e}"))?;

            if resp.status() == StatusCode::CREATED
                || resp.status() == StatusCode::METHOD_NOT_ALLOWED
                || resp.status().is_success()
            {
                created_cache.insert(acc.clone());
            } else {
                return Err(format!("MKCOL failed ({acc}): HTTP {}", resp.status()));
            }
        }
        Ok(())
    }

    pub async fn upload_file(&self, local_path: &Path, rel_path: &str) -> Result<(), String> {
        let data = tokio::fs::read(local_path)
            .await
            .map_err(|e| format!("Failed to read local file: {e}"))?;
        self.upload_bytes(data, rel_path).await
    }

    pub async fn delete_path(&self, rel_path: &str) -> Result<(), String> {
        let url = self.build_url(rel_path);
        let resp = self
            .client
            .delete(&url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| format!("DELETE error ({rel_path}): {e}"))?;

        if resp.status().is_success() || resp.status() == StatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(format!("DELETE failed ({rel_path}): HTTP {}", resp.status()))
        }
    }
}