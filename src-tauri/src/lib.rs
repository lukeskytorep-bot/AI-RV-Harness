pub mod native_generation_contract;
mod native_generation_settings;
mod native_connection_settings;
mod native_connection_identity;
mod native_connections;
mod research_evaluation;
mod training_archive;
#[cfg(test)]
#[path = "../vendor/tauri-runtime-wry/src/main_thread_target.rs"]
mod runtime_target_ownership;
mod secrets;
mod migrations;
mod field_guide_single_write;
mod field_guide_migration_053;
mod field_guide_startup_053;
mod field_guide_bootstrap_053;
mod dreaming_single_write;
mod dreaming_write_contract_053;
mod providers;
mod artifacts;
mod storage;
mod database;
mod dreaming_v2_storage;
mod workflow_ownership;
mod workflow_heartbeat;
mod dialogs;
mod documents;
#[cfg(test)]
mod ux_data_compatibility;


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let migrations = migrations::registered_migrations();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:rv_harness.db", migrations)
                .build(),
        )
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) { workflow_heartbeat::window_destroyed(window.label()); }
        })
        .invoke_handler(tauri::generate_handler![
            native_connections::native_connection_generation_settings,
            native_connections::native_connection_save_generation_settings,
            native_connections::native_connection_binding,
            native_connections::native_connection_list,
            native_connections::activate_ollama_cloud,
            native_connections::native_connection_save,
            native_connections::native_connection_discover,
            providers::store_credential,
            providers::rebind_credential,
            providers::custom_endpoint::change_custom_openai_endpoint,
            secrets::has_credential,
            secrets::delete_credential,
            secrets::credential_identity_fingerprint,
            providers::provider_discover_models,
            providers::provider_discover_model_endpoints,
            providers::provider_binding_endpoint,
            providers::provider_chat,
            providers::cancel_provider_request,
            artifacts::store_reveal_artifact,
            artifacts::store_target_artifact,
            artifacts::read_reveal_image_for_judge,
            artifacts::write_export_package,
            storage::storage_paths,
            storage::inspect_database_compatibility,
            storage::prepare_database_for_load,
            storage::start_fresh_database,
            storage::close_application,
            storage::validate_live_database,
            storage::prepare_backup,
            storage::prepare_portable_backup,
            storage::finalize_backup,
            storage::finalize_portable_backup,
            storage::inspect_portable_backup,
            storage::discard_portable_backup,
            storage::discard_backup,
            storage::list_storage_backups,
            storage::export_storage_backup,
            storage::restore_backup,
            storage::restore_portable_backup,
            storage::open_data_folder,
            storage::open_folder,
            storage::open_project_url,
            dialogs::choose_directory,
            dialogs::save_text_file,
            documents::choose_and_import_attachments,
            documents::list_builtin_documents,
            documents::read_builtin_document,
            documents::save_builtin_document,
            database::database_initialize,
            database::database_select_readonly,
            database::database_execute_write,
            database::database_execute_write_batch,
            database::database_execute_telepathic_fenced_write_batch,
            database::database_execute_post_reveal_review_fenced_write_batch,
            workflow_ownership::database_workflow_ownership,
            database::database_snapshot,
            database::database_controlled_purge
        ])
        .run(tauri::generate_context!())
        .expect("error while running AI RV Harness");
}
