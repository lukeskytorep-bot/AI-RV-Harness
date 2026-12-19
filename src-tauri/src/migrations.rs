use tauri_plugin_sql::{Migration, MigrationKind};

#[derive(Clone, Copy)]
pub(crate) struct MigrationSpec {
    pub(crate) version: i64,
    pub(crate) description: &'static str,
    pub(crate) sql: &'static str,
}

pub(crate) const MIGRATION_SPECS: &[MigrationSpec] = &[
    MigrationSpec {
        version: 1,
        description: "initial_rv_harness_schema",
        sql: include_str!("../migrations/001_initial.sql"),
    },
    MigrationSpec {
        version: 2,
        description: "provider_registry",
        sql: include_str!("../migrations/002_provider_registry.sql"),
    },
    MigrationSpec {
        version: 3,
        description: "judge_freeze_guards",
        sql: include_str!("../migrations/003_judge_freeze.sql"),
    },
    MigrationSpec {
        version: 4,
        description: "research_lock_guards",
        sql: include_str!("../migrations/004_research_lock.sql"),
    },
    MigrationSpec {
        version: 5,
        description: "workspace_source_content_and_thread_selection",
        sql: include_str!("../migrations/005_workspace_sources.sql"),
    },
    MigrationSpec {
        version: 6,
        description: "immutable_post_reveal_target_clarifications",
        sql: include_str!("../migrations/006_target_clarifications.sql"),
    },
    MigrationSpec {
        version: 7,
        description: "target_image_artifact_manifest",
        sql: include_str!("../migrations/007_target_image_artifacts.sql"),
    },
    MigrationSpec {
        version: 8,
        description: "persistent_model_favorites",
        sql: include_str!("../migrations/008_model_favorites.sql"),
    },
    MigrationSpec {
        version: 9,
        description: "append_only_post_reveal_transcript",
        sql: include_str!("../migrations/009_post_reveal_append_only.sql"),
    },
    MigrationSpec {
        version: 10,
        description: "atomic_reveal_state_transition",
        sql: include_str!("../migrations/010_atomic_reveal.sql"),
    },
    MigrationSpec {
        version: 11,
        description: "profile_ai_role_defaults",
        sql: include_str!("../migrations/011_profile_ai_defaults.sql"),
    },
    MigrationSpec {
        version: 12,
        description: "target_mutation_guards",
        sql: include_str!("../migrations/012_target_mutation_guards.sql"),
    },
    MigrationSpec {
        version: 13,
        description: "profile_viewer_generation_and_prompt_defaults",
        sql: include_str!("../migrations/013_profile_viewer_defaults.sql"),
    },
    MigrationSpec {
        version: 14,
        description: "chat_thread_archiving_and_recent_selection",
        sql: include_str!("../migrations/014_chat_thread_archiving.sql"),
    },
    MigrationSpec {
        version: 15,
        description: "is_be_identity_and_monitor_prompt",
        sql: include_str!("../migrations/015_is_be_identity_and_monitor_prompt.sql"),
    },
    MigrationSpec {
        version: 16,
        description: "training_run_checkpoints",
        sql: include_str!("../migrations/016_training_runs.sql"),
    },
    MigrationSpec {
        version: 17,
        description: "chat_thread_conversation_hierarchy",
        sql: include_str!("../migrations/017_chat_thread_conversation_hierarchy.sql"),
    },
    MigrationSpec {
        version: 18,
        description: "retire_legacy_training_target_pack",
        sql: include_str!("../migrations/018_retire_legacy_training_targets.sql"),
    },
    MigrationSpec {
        version: 19,
        description: "add_blackbox_provider",
        sql: include_str!("../migrations/019_add_blackbox_provider.sql"),
    },
    MigrationSpec {
        version: 20,
        description: "ai_center_viewer_notes",
        sql: include_str!("../migrations/020_ai_center_viewer_notes.sql"),
    },
    MigrationSpec {
        version: 21,
        description: "soft_archive_lifecycle",
        sql: include_str!("../migrations/021_soft_archive_lifecycle.sql"),
    },
    MigrationSpec {
        version: 22,
        description: "viewer_notes_source_preservation",
        sql: include_str!("../migrations/022_viewer_notes_source_preservation.sql"),
    },
    MigrationSpec {
        version: 23,
        description: "controlled_purge",
        sql: include_str!("../migrations/023_controlled_purge.sql"),
    },
    MigrationSpec {
        version: 24,
        description: "viewer_learning_field_guide_foundation",
        sql: include_str!("../migrations/024_viewer_learning_field_guide.sql"),
    },
    MigrationSpec {
        version: 25,
        description: "provider_continuation_state_persistence",
        sql: include_str!("../migrations/025_provider_continuation_state.sql"),
    },
    MigrationSpec {
        version: 26,
        description: "typed_workspaces",
        sql: include_str!("../migrations/026_typed_workspaces.sql"),
    },
    MigrationSpec {
        version: 27,
        description: "factory_training_classification_upgrade",
        sql: include_str!("../migrations/027_factory_training_classification_upgrade.sql"),
    },
    MigrationSpec {
        version: 28,
        description: "telepathic_exchange_series",
        sql: include_str!("../migrations/028_telepathic_exchange_series.sql"),
    },
    MigrationSpec {
        version: 29,
        description: "telepathic_series_run_lease",
        sql: include_str!("../migrations/029_telepathic_series_run_lease.sql"),
    },
    MigrationSpec {
        version: 30,
        description: "chat_message_attachment_metadata",
        sql: include_str!("../migrations/030_chat_message_attachment_metadata.sql"),
    },
    MigrationSpec {
        version: 31,
        description: "post_reveal_review_lease",
        sql: include_str!("../migrations/031_post_reveal_review_lease.sql"),
    },
    MigrationSpec {
        version: 32,
        description: "openrouter_sampling_profile_settings",
        sql: include_str!("../migrations/032_openrouter_sampling_profile_settings.sql"),
    },
    MigrationSpec {
        version: 33,
        description: "custom_temperature_mode",
        sql: include_str!("../migrations/033_custom_temperature_mode.sql"),
    },
    MigrationSpec {
        version: 34,
        description: "custom_reasoning_mode",
        sql: include_str!("../migrations/034_custom_reasoning_mode.sql"),
    },
    MigrationSpec {
        version: 35,
        description: "native_connection_identity",
        sql: include_str!("../migrations/035_native_connection_identity.sql"),
    },
    MigrationSpec {
        version: 36,
        description: "ollama_cloud_provider",
        sql: include_str!("../migrations/036_ollama_cloud_provider.sql"),
    },
    MigrationSpec {
        version: 37,
        description: "ollama_thinking_continuation",
        sql: include_str!("../migrations/037_ollama_thinking_continuation.sql"),
    },
    MigrationSpec {
        version: 38,
        description: "profile_target_code_mode",
        sql: include_str!("../migrations/038_profile_target_code_mode.sql"),
    },
    MigrationSpec {
        version: 39,
        description: "profile_clean_start",
        sql: include_str!("../migrations/039_profile_clean_start.sql"),
    },
    MigrationSpec {
        version: 40,
        description: "zai_preserved_thinking",
        sql: include_str!("../migrations/040_zai_preserved_thinking.sql"),
    },
    MigrationSpec {
        version: 41,
        description: "dreaming_run_ledger",
        sql: include_str!("../migrations/041_dreaming_run_ledger.sql"),
    },
    MigrationSpec {
        version: 42,
        description: "dreaming_attempt_integrity",
        sql: include_str!("../migrations/042_dreaming_attempt_integrity.sql"),
    },
    MigrationSpec {
        version: 43,
        description: "dreaming_memory_settlement",
        sql: include_str!("../migrations/043_dreaming_memory_settlement.sql"),
    },
    MigrationSpec {
        version: 44,
        description: "dreaming_preparation",
        sql: include_str!("../migrations/044_dreaming_preparation.sql"),
    },
    MigrationSpec {
        version: 45,
        description: "dreaming_v2_storage",
        sql: include_str!("../migrations/045_dreaming_v2_storage.sql"),
    },
    MigrationSpec {
        version: 46,
        description: "dreaming_v2_history_checks",
        sql: include_str!("../migrations/046_dreaming_v2_history_checks.sql"),
    },
    MigrationSpec {
        version: 47,
        description: "dreaming_v2_execution_lease",
        sql: include_str!("../migrations/047_dreaming_v2_execution_lease.sql"),
    },
    MigrationSpec {
        version: 48,
        description: "dreaming_v2_evidence_history",
        sql: include_str!("../migrations/048_dreaming_v2_evidence_history.sql"),
    },
    MigrationSpec {
        version: 49,
        description: "dreaming_v2_consolidation",
        sql: include_str!("../migrations/049_dreaming_v2_consolidation.sql"),
    },
    MigrationSpec {
        version: 50,
        description: "dreaming_v2_document_checkpoints",
        sql: include_str!("../migrations/050_dreaming_v2_document_checkpoints.sql"),
    },
    MigrationSpec {
        version: 51,
        description: "dreaming_v2_cancel",
        sql: include_str!("../migrations/051_dreaming_v2_cancel.sql"),
    },
    MigrationSpec {
        version: 52,
        description: "ai_center_memory_capacity",
        sql: include_str!("../migrations/052_ai_center_memory_capacity.sql"),
    },
    MigrationSpec {
        version: 53,
        description: "dreaming_v2_fix1_contracts",
        sql: include_str!("../migrations/053_dreaming_v2_fix1_contracts.sql"),
    },
    MigrationSpec {
        version: 54,
        description: "dreaming_v2_fix7_contracts",
        sql: include_str!("../migrations/054_dreaming_v2_fix7_contracts.sql"),
    },
    MigrationSpec {
        version: 55,
        description: "dreaming_standard",
        sql: include_str!("../migrations/055_dreaming_standard.sql"),
    },
    MigrationSpec {
        version: 56,
        description: "dreaming_notebook",
        sql: include_str!("../migrations/056_dreaming_notebook.sql"),
    },
    MigrationSpec {
        version: 57,
        description: "dreaming_compression",
        sql: include_str!("../migrations/057_dreaming_compression.sql"),
    },
    MigrationSpec {
        version: 58,
        description: "dreaming_sources",
        sql: include_str!("../migrations/058_dreaming_sources.sql"),
    },
];

pub(crate) const CURRENT_MIGRATION_VERSION: i64 =
    MIGRATION_SPECS[MIGRATION_SPECS.len() - 1].version;

pub(crate) fn registered_migrations() -> Vec<Migration> {
    MIGRATION_SPECS
        .iter()
        .map(|migration| Migration {
            version: migration.version,
            description: migration.description,
            sql: migration.sql,
            kind: MigrationKind::Up,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_is_contiguous_and_current_version_is_058() {
        let versions = MIGRATION_SPECS
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>();
        assert_eq!(versions, (1_i64..=58).collect::<Vec<_>>());
        assert_eq!(CURRENT_MIGRATION_VERSION, 58);
        assert_eq!(registered_migrations().len(), MIGRATION_SPECS.len());
    }
}
