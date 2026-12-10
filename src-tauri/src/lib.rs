use std::sync::Mutex;
use tauri::Manager;

mod agent_runtime;
mod ollama_scheduler;
mod storage;

const CORE_SYSTEM_RULES: &str = include_str!("../../Core_System_Rules.md");

const SONNE_VOICE: &str = include_str!("../../Sonne_Voice.md");

const PRO_AI_INTELLIGENCE: &str = include_str!("../../Pro_AI_Intelligence.md");

const GEMMA_INTELLIGENCE: &str = include_str!("../../Gemma_Intelligence.md");

const PRO_AI_FINAL: &str = include_str!("../../Pro_AI_Final_Instructions.md");

const GEMMA_FINAL: &str = include_str!("../../Gemma_Final_Instructions.md");

#[tauri::command]
fn greet(name: &str) -> String {
    format!(
        "Hello, {}! You've been greeted from the Rust backend!",
        name
    )
}

#[tauri::command(async)]
fn get_runtime_instructions(model: &str) -> Result<String, String> {
    let (intelligence, final_instructions) = match model {
        "pro-ai" => (PRO_AI_INTELLIGENCE, PRO_AI_FINAL),
        "gemma" => (GEMMA_INTELLIGENCE, GEMMA_FINAL),
        _ => return Err(format!("Unknown model profile: {}", model)),
    };

    Ok([
        CORE_SYSTEM_RULES,
        SONNE_VOICE,
        intelligence,
        final_instructions,
    ]
    .join(
        "

",
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("sonne-file", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            storage::handle_preview_request(app, request, responder);
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;

            let storage =
                storage::Storage::initialize(&app_data_dir).map_err(std::io::Error::other)?;

            let runtime_storage = storage.open_worker().map_err(std::io::Error::other)?;
            app.manage(Mutex::new(storage));
            app.manage(ollama_scheduler::OllamaScheduler::default());

            let scheduler = app
                .state::<ollama_scheduler::OllamaScheduler>()
                .inner()
                .clone();
            app.manage(agent_runtime::RuntimeSupervisor::new(
                app_data_dir,
                scheduler,
                runtime_storage,
            ));

            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = agent_runtime::recover_document_tasks(&app_handle) {
                    eprintln!("[sonne-agent-runtime] document recovery failed: {error}");
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            get_runtime_instructions,
            ollama_scheduler::ollama_scheduler_acquire,
            ollama_scheduler::ollama_scheduler_release,
            ollama_scheduler::ollama_scheduler_renew,
            ollama_scheduler::ollama_scheduler_cancel,
            agent_runtime::files::files_schema,
            agent_runtime::files::files_start,
            agent_runtime::files::files_status,
            agent_runtime::files::files_preview,
            agent_runtime::files::files_evidence,
            agent_runtime::files::files_model,
            agent_runtime::files::files_cancel_model,
            agent_runtime::files::files_detach,
            agent_runtime::chat::chat_prepare,
            agent_runtime::chat::chat_generate,
            agent_runtime::chat::chat_cancel,
            agent_runtime::chat::chat_finish_preparation,
            agent_runtime::agent_runtime_health,
            agent_runtime::agent_runtime_probe_tool_calling,
            agent_runtime::agent_runtime_start_task_planning,
            agent_runtime::agent_runtime_execute_task,
            storage::commands::create_chat,
            storage::commands::list_chats,
            storage::commands::get_chat,
            storage::commands::save_message,
            storage::commands::start_turn,
            storage::commands::update_message,
            storage::commands::rewind_chat,
            storage::commands::list_messages,
            storage::commands::delete_chat,
            storage::commands::create_attachment_version,
            storage::commands::add_attachment_reference,
            storage::commands::list_message_attachments,
            storage::commands::list_composer_attachments,
            storage::commands::remove_attachment_reference,
            storage::import::import_attachments,
            storage::import::import_files,
            storage::import::import_clipboard_image,
            storage::attachments::promote_composer_attachments,
            storage::attachments::read_attachment_chunk,
            storage::archive::list_archive_entries,
            storage::archive::read_archive_entry_chunk,
            storage::processing::get_attachment_processing_status,
            storage::processing::begin_attachment_processing,
            storage::processing::renew_attachment_processing_claim,
            storage::processing::save_extracted_document,
            storage::processing::save_extracted_document_binary,
            storage::processing::mark_attachment_processing_failed,
            storage::processing::get_attachment_document_context,
            storage::processing::search_attachment_documents,
            storage::processing::list_attachment_document_assets,
            storage::processing::read_attachment_document_asset,
            storage::processing::save_attachment_document_asset_vision_description,
            storage::processing::get_document_embedding_batch,
            storage::processing::save_document_embedding_batch,
            storage::processing::begin_document_embedding_index,
            storage::processing::renew_document_embedding_claim,
            storage::processing::mark_document_embedding_failed,
            storage::processing::finalize_document_embedding_index,
            storage::processing::get_document_summary_chunk_batch,
            storage::processing::clear_document_summary_stage,
            storage::processing::save_document_summary_parts,
            storage::processing::get_document_summary_parts,
            storage::processing::finalize_document_summary,
            storage::processing::get_document_summary,
            storage::tasks::create_agent_task,
            storage::tasks::get_agent_task,
            storage::tasks::list_agent_tasks,
            storage::tasks::list_recoverable_agent_tasks,
            storage::tasks::set_agent_task_status,
            storage::tasks::save_agent_task_plan,
            storage::tasks::set_agent_task_runtime_run,
            storage::tasks::upsert_agent_task_step,
            storage::tasks::claim_agent_task_step,
            storage::tasks::renew_agent_task_step_lease,
            storage::tasks::release_agent_task_step_lease,
            storage::tasks::set_agent_task_step_status,
            storage::tasks::request_agent_task_cancel,
            storage::tasks::upsert_document_coverage_units,
            storage::tasks::save_document_evidence,
            storage::tasks::set_document_coverage_unit_status,
            storage::tasks::get_document_coverage_summary,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
