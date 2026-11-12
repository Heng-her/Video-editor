use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Manager;

use crate::error::EngineError;
use crate::security::paths::strip_verbatim_prefix;

const PROJECTS_DIR_NAME: &str = "videoforge-projects";
const RECOVERY_DIR_NAME: &str = "recovery";
const PROJECT_EXTENSION: &str = ".vfproj.json";
const AUTOSAVE_EXTENSION: &str = ".autosave.json";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummaryPayload {
    pub id: String,
    pub name: String,
    pub location: String,
    pub updated_at_iso: String,
    pub has_recovery: bool,
}

pub fn resolve_projects_root(app: &tauri::AppHandle) -> Result<PathBuf, EngineError> {
    let base_data = app.path().app_local_data_dir().map_err(|e| {
        EngineError::Storage(format!("Could not resolve application data directory: {e}"))
    })?;
    Ok(strip_verbatim_prefix(&base_data.join(PROJECTS_DIR_NAME)))
}

/// Validates a project identifier so it is safe to map directly onto a file name.
pub fn validate_project_id(raw_id: &str) -> Result<String, EngineError> {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(EngineError::Validation(
            "Project ID must be between 1 and 128 characters.".into(),
        ));
    }

    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(EngineError::PathSecurity(
            "Project ID contains disallowed characters; only ASCII letters, digits, '_' and '-' are permitted.".into(),
        ));
    }

    Ok(trimmed.to_string())
}

fn project_file_path(root: &Path, project_id: &str) -> Result<PathBuf, EngineError> {
    let valid_id = validate_project_id(project_id)?;
    Ok(root.join(format!("{valid_id}{PROJECT_EXTENSION}")))
}

fn recovery_file_path(root: &Path, project_id: &str) -> Result<PathBuf, EngineError> {
    let valid_id = validate_project_id(project_id)?;
    Ok(root
        .join(RECOVERY_DIR_NAME)
        .join(format!("{valid_id}{AUTOSAVE_EXTENSION}")))
}

fn ensure_matching_document_id(
    expected_id: &str,
    document: &serde_json::Value,
) -> Result<(), EngineError> {
    let doc_id = document
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .ok_or_else(|| EngineError::Validation("Project document must include a string 'id' field.".into()))?;

    if doc_id != expected_id {
        return Err(EngineError::Validation(format!(
            "Project document id '{doc_id}' does not match requested project id '{expected_id}'."
        )));
    }
    Ok(())
}

async fn atomic_write_json(target: &Path, document: &serde_json::Value) -> Result<(), EngineError> {
    let parent = target
        .parent()
        .ok_or_else(|| EngineError::Storage("Project target path has no parent directory.".into()))?;

    tokio::fs::create_dir_all(parent).await.map_err(|e| {
        EngineError::Storage(format!(
            "Failed to create project directory '{}': {e}",
            parent.display()
        ))
    })?;

    let bytes = serde_json::to_vec_pretty(document)
        .map_err(|e| EngineError::Storage(format!("Failed to serialize project JSON: {e}")))?;

    let temp_name = format!(
        "{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("project"),
        uuid::Uuid::new_v4()
    );
    let temp_path = parent.join(temp_name);

    tokio::fs::write(&temp_path, &bytes).await.map_err(|e| {
        EngineError::Storage(format!(
            "Failed to write temporary project file '{}': {e}",
            temp_path.display()
        ))
    })?;

    if let Err(err) = tokio::fs::rename(&temp_path, target).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(EngineError::Storage(format!(
            "Failed to commit project file '{}': {err}",
            target.display()
        )));
    }

    Ok(())
}

pub async fn list_projects_in_dir(root: &Path) -> Result<Vec<ProjectSummaryPayload>, EngineError> {
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut entries = tokio::fs::read_dir(root).await.map_err(|e| {
        EngineError::Storage(format!(
            "Failed to read projects directory '{}': {e}",
            root.display()
        ))
    })?;

    let mut summaries = Vec::new();
    while let Some(entry) = entries.next_entry().await.map_err(|e| {
        EngineError::Storage(format!("Failed while iterating projects directory: {e}"))
    })? {
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !file_name.ends_with(PROJECT_EXTENSION) {
            continue;
        }

        let raw_bytes = match tokio::fs::read(&path).await {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        let Ok(json) = serde_json::from_slice::<serde_json::Value>(&raw_bytes) else {
            continue;
        };

        let Some(id) = json.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        let Ok(valid_id) = validate_project_id(id) else {
            continue;
        };
        let name = json
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled Project")
            .to_string();
        let Some(updated_at_iso) = json
            .get("updatedAtIso")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let recovery_path = recovery_file_path(root, &valid_id)?;
        let has_recovery = recovery_path.is_file();

        summaries.push(ProjectSummaryPayload {
            id: valid_id,
            name,
            location: strip_verbatim_prefix(&path).to_string_lossy().into_owned(),
            updated_at_iso: updated_at_iso.to_string(),
            has_recovery,
        });
    }

    summaries.sort_by(|a, b| b.updated_at_iso.cmp(&a.updated_at_iso));
    Ok(summaries)
}

pub async fn load_project_in_dir(
    root: &Path,
    project_id: &str,
) -> Result<serde_json::Value, EngineError> {
    let path = project_file_path(root, project_id)?;
    if !path.is_file() {
        return Err(EngineError::NotFound(format!(
            "Project file '{}' does not exist.",
            path.display()
        )));
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| {
        EngineError::Storage(format!("Failed to read project '{}': {e}", path.display()))
    })?;
    serde_json::from_slice(&bytes).map_err(|e| {
        EngineError::Validation(format!(
            "Project file '{}' contains invalid JSON: {e}",
            path.display()
        ))
    })
}

pub async fn save_project_in_dir(
    root: &Path,
    project_id: &str,
    document: &serde_json::Value,
) -> Result<(), EngineError> {
    let valid_id = validate_project_id(project_id)?;
    ensure_matching_document_id(&valid_id, document)?;
    let target = project_file_path(root, &valid_id)?;
    atomic_write_json(&target, document).await
}

pub async fn save_autosave_in_dir(
    root: &Path,
    project_id: &str,
    document: &serde_json::Value,
) -> Result<(), EngineError> {
    let valid_id = validate_project_id(project_id)?;
    ensure_matching_document_id(&valid_id, document)?;
    let target = recovery_file_path(root, &valid_id)?;
    atomic_write_json(&target, document).await
}

pub async fn load_recovery_in_dir(
    root: &Path,
    project_id: &str,
) -> Result<Option<serde_json::Value>, EngineError> {
    let path = recovery_file_path(root, project_id)?;
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| {
        EngineError::Storage(format!(
            "Failed to read autosave recovery '{}': {e}",
            path.display()
        ))
    })?;
    let parsed = serde_json::from_slice(&bytes).map_err(|e| {
        EngineError::Validation(format!(
            "Recovery file '{}' contains invalid JSON: {e}",
            path.display()
        ))
    })?;
    Ok(Some(parsed))
}

pub async fn clear_recovery_in_dir(root: &Path, project_id: &str) -> Result<(), EngineError> {
    let path = recovery_file_path(root, project_id)?;
    if path.exists() {
        tokio::fs::remove_file(&path).await.map_err(|e| {
            EngineError::Storage(format!(
                "Failed to clear recovery file '{}': {e}",
                path.display()
            ))
        })?;
    }
    Ok(())
}

pub async fn delete_project_in_dir(root: &Path, project_id: &str) -> Result<(), EngineError> {
    let project_path = project_file_path(root, project_id)?;
    if project_path.exists() {
        tokio::fs::remove_file(&project_path).await.map_err(|e| {
            EngineError::Storage(format!(
                "Failed to delete project file '{}': {e}",
                project_path.display()
            ))
        })?;
    }
    clear_recovery_in_dir(root, project_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_doc(id: &str, name: &str, updated_at: &str) -> serde_json::Value {
        serde_json::json!({
            "schemaVersion": 1,
            "id": id,
            "name": name,
            "createdAtIso": updated_at,
            "updatedAtIso": updated_at,
            "assets": [],
            "timeline": {
                "frameRateNum": 30,
                "frameRateDen": 1,
                "width": 1920,
                "height": 1080,
                "tracks": []
            },
            "exportSettings": {}
        })
    }

    #[test]
    fn rejects_unsafe_project_ids() {
        assert!(validate_project_id("").is_err());
        assert!(validate_project_id("../escape").is_err());
        assert!(validate_project_id("a/b").is_err());
        assert!(validate_project_id(r"a\b").is_err());
        assert!(validate_project_id("proj_abc-123").is_ok());
    }

    #[tokio::test]
    async fn saves_lists_recovers_and_deletes_projects_atomically() {
        let root = std::env::temp_dir().join(format!("vf_storage_test_{}", uuid::Uuid::new_v4()));

        let older = sample_doc("proj_1", "Khmer Vlog", "2026-11-12T01:00:00Z");
        let newer = sample_doc("proj_2", "Tutorial Cut", "2026-11-12T02:00:00Z");

        save_project_in_dir(&root, "proj_1", &older)
            .await
            .expect("save older project");
        save_project_in_dir(&root, "proj_2", &newer)
            .await
            .expect("save newer project");
        save_autosave_in_dir(&root, "proj_1", &older)
            .await
            .expect("save autosave");

        // Mismatched document ID must be rejected
        assert!(matches!(
            save_project_in_dir(&root, "proj_1", &newer).await,
            Err(EngineError::Validation(_))
        ));

        let summaries = list_projects_in_dir(&root).await.expect("list projects");
        assert_eq!(summaries.len(), 2);
        assert_eq!(summaries[0].id, "proj_2");
        assert!(!summaries[0].has_recovery);
        assert_eq!(summaries[1].id, "proj_1");
        assert!(summaries[1].has_recovery);

        let loaded = load_project_in_dir(&root, "proj_1")
            .await
            .expect("load project");
        assert_eq!(loaded["name"], "Khmer Vlog");

        let recovered = load_recovery_in_dir(&root, "proj_1")
            .await
            .expect("load recovery");
        assert!(recovered.is_some());

        clear_recovery_in_dir(&root, "proj_1")
            .await
            .expect("clear recovery");
        assert!(load_recovery_in_dir(&root, "proj_1")
            .await
            .expect("check cleared")
            .is_none());

        delete_project_in_dir(&root, "proj_1")
            .await
            .expect("delete project");
        assert!(load_project_in_dir(&root, "proj_1").await.is_err());

        std::fs::remove_dir_all(&root).ok();
    }
}

