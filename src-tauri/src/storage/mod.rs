pub mod archive;

mod chat;
pub mod file_engine;
pub mod processing;
pub mod reconciliation;
pub(crate) mod retrieval;
mod schema;
pub mod tasks;

use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use rusqlite::{Connection, OpenFlags};
use schema::{
    INITIAL_SCHEMA, MIGRATION_1_TO_2, MIGRATION_2_TO_3, MIGRATION_3_TO_4, MIGRATION_4_TO_5,
    MIGRATION_5_TO_6, MIGRATION_6_TO_7, MIGRATION_7_TO_8, SCHEMA_VERSION,
};

pub(super) const MAX_FILE_SIZE_BYTES: u64 = 512 * 1024 * 1024;
pub(super) const MAX_IMPORT_BATCH_SIZE_BYTES: u64 = 1024 * 1024 * 1024;
pub(super) const MAX_IMPORT_FILES: usize = 100;

pub struct Storage {
    connection: Connection,
    chat_session: std::sync::Arc<chat::ChatSession>,
    root_dir: PathBuf,
}

fn register_sqlite_vec() -> Result<(), String> {
    static REGISTRATION: OnceLock<Result<(), i32>> = OnceLock::new();

    REGISTRATION
        .get_or_init(|| unsafe {
            let result = rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
                sqlite_vec::sqlite3_vec_init as *const (),
            )));

            if result == rusqlite::ffi::SQLITE_OK {
                Ok(())
            } else {
                Err(result)
            }
        })
        .as_ref()
        .map(|_| ())
        .map_err(|code| format!("Cannot register sqlite-vec extension: SQLite error {code}"))
}

fn sqlite_version_at_least(version: &str, minimum: (u32, u32, u32)) -> bool {
    let mut parts = version.split('.');
    let Some(major) = parts.next().and_then(|value| value.parse::<u32>().ok()) else {
        return false;
    };
    let Some(minor) = parts.next().and_then(|value| value.parse::<u32>().ok()) else {
        return false;
    };
    let Some(patch) = parts.next().and_then(|value| value.parse::<u32>().ok()) else {
        return false;
    };

    (major, minor, patch) >= minimum
}

impl Storage {
    pub fn initialize(app_data_dir: &Path) -> Result<Self, String> {
        register_sqlite_vec()?;
        let root_dir = app_data_dir.join("storage");

        blobs::ensure_storage_directories(&root_dir)?;

        let database_path = root_dir.join("sonne.db");

        let mut connection = Connection::open_with_flags(
            &database_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
        )
        .map_err(|error| format!("Cannot open Sonne database: {error}"))?;

        let _: String = connection
            .query_row("SELECT vec_version()", [], |row| row.get(0))
            .map_err(|error| format!("sqlite-vec extension is unavailable: {error}"))?;

        connection
            .busy_timeout(Duration::from_secs(10))
            .map_err(|error| format!("Cannot configure database timeout: {error}"))?;

        connection
            .execute_batch(
                "
                PRAGMA foreign_keys = ON;
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;
                PRAGMA temp_store = MEMORY;
                PRAGMA mmap_size = 268435456;
                ",
            )
            .map_err(|error| format!("Cannot configure SQLite: {error}"))?;

        let current_version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(|error| format!("Cannot read database version: {error}"))?;

        if current_version > 9 {
            return Err(format!(
                "Database version {current_version} is newer than supported version 9"
            ));
        }

        if current_version < SCHEMA_VERSION {
            let transaction = connection
                .transaction()
                .map_err(|error| format!("Cannot begin schema migration: {error}"))?;

            match current_version {
                0 => {
                    transaction
                        .execute_batch(INITIAL_SCHEMA)
                        .map_err(|error| format!("Cannot initialize database schema: {error}"))?;

                    transaction
                        .execute_batch(MIGRATION_1_TO_2)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 1 to 2: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_2_TO_3)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 2 to 3: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_3_TO_4)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 3 to 4: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_4_TO_5)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 4 to 5: {error}")
                        })?;
                }
                1 => {
                    transaction
                        .execute_batch(MIGRATION_1_TO_2)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 1 to 2: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_2_TO_3)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 2 to 3: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_3_TO_4)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 3 to 4: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_4_TO_5)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 4 to 5: {error}")
                        })?;
                }
                2 => {
                    transaction
                        .execute_batch(MIGRATION_2_TO_3)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 2 to 3: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_3_TO_4)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 3 to 4: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_4_TO_5)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 4 to 5: {error}")
                        })?;
                }
                3 => {
                    transaction
                        .execute_batch(MIGRATION_3_TO_4)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 3 to 4: {error}")
                        })?;
                    transaction
                        .execute_batch(MIGRATION_4_TO_5)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 4 to 5: {error}")
                        })?;
                }
                4 => {
                    transaction
                        .execute_batch(MIGRATION_4_TO_5)
                        .map_err(|error| {
                            format!("Cannot migrate database schema 4 to 5: {error}")
                        })?;
                }
                5 => {}
                6 => {}
                7 => {}
                version => {
                    return Err(format!("No migration path from database version {version}"));
                }
            }

            if current_version < 6 {
                transaction
                    .execute_batch(MIGRATION_5_TO_6)
                    .map_err(|error| format!("Cannot migrate database schema 5 to 6: {error}"))?;
            }

            if current_version < 7 {
                transaction
                    .execute_batch(MIGRATION_6_TO_7)
                    .map_err(|error| format!("Cannot migrate database schema 6 to 7: {error}"))?;
            }

            if current_version < 8 {
                transaction
                    .execute_batch(MIGRATION_7_TO_8)
                    .map_err(|error| format!("Cannot migrate database schema 7 to 8: {error}"))?;
            }

            transaction
                .pragma_update(None, "user_version", SCHEMA_VERSION)
                .map_err(|error| format!("Cannot update database version: {error}"))?;

            transaction
                .commit()
                .map_err(|error| format!("Cannot commit schema migration: {error}"))?;
        }

        blobs::recover_interrupted_operations(&connection, &root_dir)?;
        processing::recover_interrupted_document_processing(&connection)?;
        if current_version == 9 {
            file_engine::recover_stages(&connection, &root_dir)?;
        }
        let chat_session =
            std::sync::Arc::new(chat::ChatSession::open(&root_dir, &mut connection)?);
        Ok(Self {
            chat_session,
            connection,
            root_dir,
        })
    }

    /// Opens an independent connection for a bounded blocking storage job.
    ///
    /// The global application connection remains protected by its mutex, while long file
    /// imports and extracted-document writes use this connection so they do not hold that
    /// mutex during filesystem I/O. SQLite still serializes writers; WAL allows readers to
    /// continue while a worker is preparing blobs.
    pub fn open_worker(&self) -> Result<Self, String> {
        register_sqlite_vec()?;

        let database_path = self.root_dir.join("sonne.db");
        let connection = Connection::open_with_flags(
            &database_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
        )
        .map_err(|error| format!("Cannot open worker database connection: {error}"))?;

        connection
            .busy_timeout(Duration::from_secs(10))
            .map_err(|error| format!("Cannot configure worker database timeout: {error}"))?;
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA temp_store = MEMORY;
                 PRAGMA mmap_size = 268435456;",
            )
            .map_err(|error| format!("Cannot configure worker SQLite connection: {error}"))?;

        let journal_mode: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .map_err(|error| format!("Cannot inspect worker journal mode: {error}"))?;
        if !journal_mode.eq_ignore_ascii_case("wal") {
            return Err(format!(
                "Worker connection requires SQLite WAL mode, found {journal_mode}"
            ));
        }

        let sqlite_version: String = connection
            .query_row("SELECT sqlite_version()", [], |row| row.get(0))
            .map_err(|error| format!("Cannot inspect SQLite runtime version: {error}"))?;
        if !sqlite_version_at_least(&sqlite_version, (3, 54, 0)) {
            return Err(format!(
                "Worker connections require SQLite 3.54.0 or newer (WAL-reset and CVE-2026-119375 fixes); found {sqlite_version}"
            ));
        }

        let vector_extension: String = connection
            .query_row("SELECT vec_version()", [], |row| row.get(0))
            .map_err(|error| format!("sqlite-vec is unavailable on worker connection: {error}"))?;
        if vector_extension.trim().is_empty() {
            return Err("sqlite-vec returned an empty worker extension version".into());
        }

        let schema_version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(|error| format!("Cannot inspect worker schema version: {error}"))?;
        if !matches!(schema_version, SCHEMA_VERSION | 9) {
            return Err(format!(
                "Worker database schema mismatch: expected {SCHEMA_VERSION}, found {schema_version}"
            ));
        }

        Ok(Self {
            connection,
            root_dir: self.root_dir.clone(),
            chat_session: self.chat_session.clone(),
        })
    }

    pub fn connection(&self) -> &Connection {
        &self.connection
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }
}

mod records;
pub use records::{ChatRecord, MessageRecord, StartTurnRecord};

pub mod commands;

mod blobs;

pub mod attachments;
pub use attachments::{AttachmentReferenceRecord, AttachmentVersionRecord};

pub mod import;

mod preview;
pub use preview::handle_preview_request;

#[cfg(test)]
mod sqlite_version_tests {
    use super::sqlite_version_at_least;

    #[test]
    fn accepts_the_patched_sqlite_version_and_newer_releases() {
        assert!(sqlite_version_at_least("3.54.0", (3, 54, 0)));
        assert!(sqlite_version_at_least("3.54.1", (3, 54, 0)));
        assert!(sqlite_version_at_least("4.0.0", (3, 54, 0)));
    }

    #[test]
    fn rejects_vulnerable_sqlite_versions_and_malformed_values() {
        assert!(!sqlite_version_at_least("3.53.2", (3, 54, 0)));
        assert!(!sqlite_version_at_least("3.51.3", (3, 54, 0)));
        assert!(!sqlite_version_at_least("unknown", (3, 54, 0)));
        assert!(!sqlite_version_at_least("3.51", (3, 54, 0)));
    }
}

#[cfg(test)]
mod sqlite_vec_integration_tests {
    use super::Storage;
    use std::{
        fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct TestDirectory(PathBuf);

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn initializes_sqlite_vec_and_performs_vector_search() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock error")
            .as_nanos();

        let directory = TestDirectory(
            std::env::temp_dir().join(format!("sonne-sqlite-vec-{}-{nonce}", std::process::id())),
        );

        fs::create_dir_all(&directory.0).expect("cannot create temporary test directory");

        let storage = Storage::initialize(&directory.0)
            .expect("storage initialization and migrations must succeed");

        let connection = storage.connection();

        let schema_version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .expect("cannot read schema version");

        assert_eq!(
            schema_version,
            super::schema::SCHEMA_VERSION,
            "database schema version must match the current version"
        );

        for table in [
            "document_summaries",
            "document_summary_parts",
            "document_embedding_jobs",
        ] {
            let exists: bool = connection
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM sqlite_master
                        WHERE type = 'table' AND name = ?1
                    )",
                    [table],
                    |row| row.get(0),
                )
                .expect("failed to check schema v4 tables");

            assert!(exists, "missing schema v4 table: {table}");
        }

        let extension_version: String = connection
            .query_row("SELECT vec_version()", [], |row| row.get(0))
            .expect("sqlite-vec must be loaded");

        assert!(
            !extension_version.is_empty(),
            "sqlite-vec version must not be empty"
        );

        let table_exists: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'document_vectors_nomic'",
                [],
                |row| row.get(0),
            )
            .expect("cannot inspect vector table");

        assert_eq!(table_exists, 1, "vec0 table must exist");

        let vector: Vec<f32> = (0..768)
            .map(|index| if index == 0 { 1.0 } else { 0.0 })
            .collect();

        let vector_bytes: Vec<u8> = vector
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();

        connection
            .execute(
                "INSERT INTO document_vectors_nomic (chunk_id, embedding)
                 VALUES (?1, ?2)",
                rusqlite::params!["test-chunk-001", vector_bytes],
            )
            .expect("vec0 must accept a 768-dimensional embedding");

        let matched_chunk: String = connection
            .query_row(
                "SELECT chunk_id
                 FROM document_vectors_nomic
                 WHERE embedding MATCH ?1 AND k = 1
                 ORDER BY distance",
                [vector_bytes.as_slice()],
                |row| row.get(0),
            )
            .expect("vector similarity search must succeed");

        assert_eq!(matched_chunk, "test-chunk-001");

        // sqlite-vec v0.1.9 accepts an ID-IN subquery as a KNN prefilter.
        // The excluded vector is intentionally identical and would otherwise
        // tie for the nearest result; it must not appear in the filtered top-K.
        connection
            .execute(
                "INSERT INTO document_vectors_nomic (chunk_id, embedding)
                 VALUES (?1, ?2)",
                rusqlite::params!["test-chunk-002", vector_bytes.as_slice()],
            )
            .expect("vec0 must accept a second text-primary-key vector");

        let filtered_chunks = {
            let mut statement = connection
                .prepare(
                    "WITH allowed_ids(chunk_id) AS (
                        SELECT 'test-chunk-001'
                     )
                     SELECT chunk_id
                     FROM document_vectors_nomic
                     WHERE embedding MATCH ?1
                       AND k = 2
                       AND document_vectors_nomic.chunk_id IN (
                            SELECT chunk_id FROM allowed_ids
                       )
                     ORDER BY distance ASC",
                )
                .expect("vec0 must prepare the ID-IN KNN prefilter query");
            let rows = statement
                .query_map([vector_bytes.as_slice()], |row| row.get::<_, String>(0))
                .expect("vec0 must execute the ID-IN KNN prefilter query");
            rows.collect::<Result<Vec<_>, _>>()
                .expect("vec0 must return the filtered IDs")
        };
        assert_eq!(filtered_chunks, vec!["test-chunk-001".to_string()]);

        drop(storage);

        println!("sqlite-vec version: {extension_version}");
        println!("schema version: {schema_version}");
        println!("vector table: available");
        println!("768-dimensional insert and similarity search: passed");
    }

    #[test]
    fn opens_a_worker_connection_without_reinitializing_the_database() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock error")
            .as_nanos();
        let directory = TestDirectory(std::env::temp_dir().join(format!(
            "sonne-sqlite-worker-{}-{nonce}",
            std::process::id()
        )));
        fs::create_dir_all(&directory.0).expect("cannot create temporary test directory");

        let storage = Storage::initialize(&directory.0).expect("primary storage should initialize");
        let worker = storage
            .open_worker()
            .expect("WAL worker connection should open");

        let main_journal_mode: String = storage
            .connection()
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("main connection should expose journal mode");
        let worker_journal_mode: String = worker
            .connection()
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("worker connection should expose journal mode");
        assert_eq!(main_journal_mode.to_ascii_lowercase(), "wal");
        assert_eq!(worker_journal_mode.to_ascii_lowercase(), "wal");

        storage
            .connection()
            .execute(
                "CREATE TABLE worker_connection_probe (value TEXT NOT NULL)",
                [],
            )
            .expect("main connection should create the probe table");

        worker
            .connection()
            .execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT INTO worker_connection_probe (value) VALUES ('committed later');",
            )
            .expect("worker connection should begin a write transaction");

        let visible_before_commit: i64 = storage
            .connection()
            .query_row("SELECT COUNT(*) FROM worker_connection_probe", [], |row| {
                row.get(0)
            })
            .expect("WAL reader should remain available while worker writes");
        assert_eq!(visible_before_commit, 0);

        worker
            .connection()
            .execute_batch("COMMIT")
            .expect("worker connection should commit its transaction");

        let visible_after_commit: String = storage
            .connection()
            .query_row("SELECT value FROM worker_connection_probe", [], |row| {
                row.get(0)
            })
            .expect("main connection should see the worker commit");
        assert_eq!(visible_after_commit, "committed later");
    }
}

#[cfg(test)]
mod storage_lifecycle_tests {
    use super::Storage;
    use std::{
        fs,
        io::Cursor,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };
    struct TestDirectory(PathBuf);
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn storage() -> (TestDirectory, Storage) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = TestDirectory(std::env::temp_dir().join(format!(
            "sonne-storage-lifecycle-{}-{nonce}",
            std::process::id()
        )));
        fs::create_dir_all(&directory.0).unwrap();
        let storage = Storage::initialize(&directory.0).expect("storage should initialize");
        (directory, storage)
    }

    #[test]
    fn deleting_chat_prunes_only_unshared_attachment_versions_and_blobs() {
        let (_directory, mut storage) = storage();
        let first = storage.create_chat("first").unwrap();
        let second = storage.create_chat("second").unwrap();
        let blob = storage
            .store_blob(Cursor::new(b"shared attachment".to_vec()))
            .unwrap();
        let version = storage
            .create_attachment_version(None, &blob.sha256, "shared.txt", "txt", "text/plain")
            .unwrap();
        storage
            .add_attachment_reference(&first.id, &version.id, None, "composer", 0)
            .unwrap();
        storage
            .add_attachment_reference(&second.id, &version.id, None, "composer", 0)
            .unwrap();

        assert!(storage.delete_chat(&first.id).unwrap());
        let shared: bool = storage
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(shared, "blob referenced by another chat must remain");

        assert!(storage.delete_chat(&second.id).unwrap());
        let remains: bool = storage
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!remains, "last unreferenced blob should be pruned");
        assert!(!storage.root_dir().join(&blob.relative_path).exists());
    }

    #[test]
    fn operation_journal_keeps_blob_hash_after_blob_row_is_deleted() {
        let (_directory, mut storage) = storage();
        let blob = storage
            .store_blob(Cursor::new(b"journal snapshot".to_vec()))
            .unwrap();
        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                id, operation_type, blob_sha256, target_path, state, created_at, updated_at
             ) VALUES ('journal-test', 'delete_blob', ?1, ?2, 'PENDING', 1, 1)",
                rusqlite::params![blob.sha256, blob.relative_path],
            )
            .unwrap();
        storage
            .connection()
            .execute("DELETE FROM blobs WHERE sha256 = ?1", [&blob.sha256])
            .unwrap();
        let retained: String = storage
            .connection()
            .query_row(
                "SELECT blob_sha256 FROM storage_operations WHERE id = 'journal-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained, blob.sha256);
    }
    #[test]
    fn startup_recovers_blob_deletion_after_chat_delete_commit() {
        let (directory, mut storage) = storage();
        let chat = storage.create_chat("interrupted deletion").unwrap();
        let blob = storage
            .store_blob(Cursor::new(b"delete chat crash recovery".to_vec()))
            .unwrap();
        let version = storage
            .create_attachment_version(None, &blob.sha256, "recovery.txt", "txt", "text/plain")
            .unwrap();

        storage
            .add_attachment_reference(&chat.id, &version.id, None, "composer", 0)
            .unwrap();

        let attachment_id: String = storage
            .connection()
            .query_row(
                "SELECT attachment_id FROM attachment_versions WHERE id = ?1",
                [&version.id],
                |row| row.get(0),
            )
            .unwrap();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                    id, operation_type, blob_sha256, target_path,
                    state, created_at, updated_at
                ) VALUES (
                    'delete-chat-crash-test', 'delete_blob', ?1, ?2,
                    'PENDING', 1, 1
                )",
                rusqlite::params![blob.sha256, blob.relative_path],
            )
            .unwrap();

        // Simulate the committed database state after delete_chat,
        // but before its physical blob removal.
        storage
            .connection()
            .execute("DELETE FROM chats WHERE id = ?1", [&chat.id])
            .unwrap();

        storage
            .connection()
            .execute(
                "DELETE FROM attachment_versions
                 WHERE id = ?1
                   AND NOT EXISTS (
                       SELECT 1 FROM attachment_references
                       WHERE attachment_version_id = ?1
                   )",
                [&version.id],
            )
            .unwrap();

        storage
            .connection()
            .execute(
                "DELETE FROM attachments
                 WHERE id = ?1
                   AND NOT EXISTS (
                       SELECT 1 FROM attachment_versions
                       WHERE attachment_id = ?1
                   )",
                [&attachment_id],
            )
            .unwrap();

        storage
            .connection()
            .execute(
                "DELETE FROM blobs
                 WHERE sha256 = ?1
                   AND NOT EXISTS (
                       SELECT 1 FROM attachment_versions WHERE blob_sha256 = ?1
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM document_assets WHERE blob_sha256 = ?1
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM archive_entries WHERE blob_sha256 = ?1
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM extracted_documents WHERE blob_sha256 = ?1
                   )",
                [&blob.sha256],
            )
            .unwrap();

        assert!(
            storage.root_dir().join(&blob.relative_path).exists(),
            "physical blob must still exist at the simulated crash point"
        );

        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup should recover interrupted chat deletion");

        assert!(
            !recovered.root_dir().join(&blob.relative_path).exists(),
            "recovery should remove the orphan physical blob"
        );

        let metadata_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!metadata_exists, "orphan blob metadata must remain deleted");

        let state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations
                 WHERE id = 'delete-chat-crash-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "COMPLETED");

        drop(recovered);

        let recovered_again =
            Storage::initialize(&directory.0).expect("second startup should remain successful");

        let state_again: String = recovered_again
            .connection()
            .query_row(
                "SELECT state FROM storage_operations
                 WHERE id = 'delete-chat-crash-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state_again, "COMPLETED");
    }

    #[test]
    fn startup_recovery_preserves_blob_referenced_by_another_chat_during_delete() {
        let (directory, mut storage) = storage();
        let first = storage.create_chat("first shared chat").unwrap();
        let second = storage.create_chat("second shared chat").unwrap();

        let blob = storage
            .store_blob(Cursor::new(b"still referenced blob".to_vec()))
            .unwrap();

        let version = storage
            .create_attachment_version(
                None,
                &blob.sha256,
                "shared-recovery.txt",
                "txt",
                "text/plain",
            )
            .unwrap();

        storage
            .add_attachment_reference(&first.id, &version.id, None, "composer", 0)
            .unwrap();
        storage
            .add_attachment_reference(&second.id, &version.id, None, "composer", 0)
            .unwrap();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                    id, operation_type, blob_sha256, target_path,
                    state, created_at, updated_at
                ) VALUES (
                    'shared-delete-recovery-test', 'delete_blob', ?1, ?2,
                    'PENDING', 1, 1
                )",
                rusqlite::params![blob.sha256, blob.relative_path],
            )
            .unwrap();

        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup should preserve a still-referenced blob");

        let metadata_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();

        assert!(
            metadata_exists,
            "referenced blob metadata must be preserved"
        );
        assert!(
            recovered.root_dir().join(&blob.relative_path).exists(),
            "referenced physical blob must be preserved"
        );

        let second_reference_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM attachment_references
                    WHERE chat_id = ?1 AND attachment_version_id = ?2
                )",
                rusqlite::params![second.id, version.id],
                |row| row.get(0),
            )
            .unwrap();

        assert!(
            second_reference_exists,
            "the other chat's attachment reference must remain intact"
        );

        let state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations
                 WHERE id = 'shared-delete-recovery-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(
            state, "FAILED",
            "recovery must retain a diagnostic state when deletion is unsafe"
        );
    }

    #[test]
    fn startup_recovers_unreferenced_blobs_from_failed_import_journal() {
        let (directory, mut storage) = storage();
        let blob = storage
            .store_blob(Cursor::new(b"interrupted import".to_vec()))
            .unwrap();
        let metadata = serde_json::json!({
            "chatId": "deleted-chat",
            "files": [{"blobSha256": blob.sha256}]
        })
        .to_string();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                id, operation_type, state, metadata_json, created_at, updated_at
             ) VALUES ('failed-import-test', 'import_batch', 'FAILED', ?1, 1, 1)",
                [metadata],
            )
            .unwrap();
        drop(storage);

        let recovered = Storage::initialize(&directory.0).expect("startup recovery should succeed");
        let exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!exists, "orphan blob metadata should be removed");
        assert!(!recovered.root_dir().join(&blob.relative_path).exists());

        let state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = 'failed-import-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "COMPLETED");

        drop(recovered);

        let recovered_again =
            Storage::initialize(&directory.0).expect("second startup recovery should succeed");
        let state_again: String = recovered_again
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = 'failed-import-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state_again, "COMPLETED");
    }

    #[test]
    fn startup_recovery_preserves_blobs_referenced_by_attachments() {
        let (directory, mut storage) = storage();
        let chat = storage.create_chat("shared").unwrap();
        let blob = storage
            .store_blob(Cursor::new(b"referenced import blob".to_vec()))
            .unwrap();
        let version = storage
            .create_attachment_version(None, &blob.sha256, "shared.txt", "txt", "text/plain")
            .unwrap();
        storage
            .add_attachment_reference(&chat.id, &version.id, None, "composer", 0)
            .unwrap();

        let metadata = serde_json::json!({
            "chatId": chat.id,
            "files": [{"blobSha256": blob.sha256}]
        })
        .to_string();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                id, operation_type, state, metadata_json, created_at, updated_at
             ) VALUES ('referenced-import-test', 'import_batch', 'FAILED', ?1, 1, 1)",
                [metadata],
            )
            .unwrap();

        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup recovery should preserve referenced blob");

        let exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(exists);
        assert!(recovered.root_dir().join(&blob.relative_path).exists());

        let state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = 'referenced-import-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "COMPLETED");
    }

    #[test]
    fn startup_recovery_keeps_invalid_import_journal_failed() {
        let (directory, storage) = storage();
        let metadata = serde_json::json!({
            "chatId": "invalid-chat",
            "files": [{"blobSha256": "invalid-hash"}]
        })
        .to_string();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                id, operation_type, state, metadata_json, created_at, updated_at
             ) VALUES ('invalid-import-test', 'import_batch', 'FAILED', ?1, 1, 1)",
                [metadata],
            )
            .unwrap();

        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("invalid import journal should not prevent startup");

        let (state, error): (String, Option<String>) = recovered.connection().query_row(
            "SELECT state, error_message FROM storage_operations WHERE id = 'invalid-import-test'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();

        assert_eq!(state, "FAILED");
        assert!(
            error.unwrap_or_default().contains("invalid SHA-256"),
            "invalid journal should retain a diagnostic error"
        );
    }
    #[test]
    fn startup_recovers_blob_completed_before_parent_import_metadata_update() {
        let (directory, mut storage) = storage();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                    id, operation_type, state, metadata_json, created_at, updated_at
                 ) VALUES (
                    'import-crash-window-test',
                    'import_batch',
                    'PROCESSING',
                    ?1,
                    1,
                    1
                 )",
                [serde_json::json!({
                    "chatId": "crash-window-chat",
                    "files": []
                })
                .to_string()],
            )
            .unwrap();

        // Simulate a child blob that completed successfully, followed by
        // a crash before the parent import journal recorded its SHA.
        let blob = storage
            .store_blob_with_parent(
                Cursor::new(b"completed child before parent update".to_vec()),
                1024 * 1024,
                Some("import-crash-window-test"),
            )
            .unwrap();

        let child_id: String = storage
            .connection()
            .query_row(
                "SELECT id FROM storage_operations
                 WHERE operation_type = 'store_blob'
                   AND metadata_json IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert!(storage.root_dir().join(&blob.relative_path).exists());
        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup should recover the interrupted import");

        let blob_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();

        assert!(!blob_exists, "orphan blob metadata should be removed");
        assert!(
            !recovered.root_dir().join(&blob.relative_path).exists(),
            "orphan physical blob should be removed"
        );

        let parent_state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations
                 WHERE id = 'import-crash-window-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        let child_state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = ?1",
                [&child_id],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(parent_state, "COMPLETED");
        assert_eq!(child_state, "COMPLETED");
    }

    #[test]
    fn startup_recovers_interrupted_document_asset_batch_from_child_journal() {
        let (directory, mut storage) = storage();
        let operation_id = "document-assets-crash-window-test";

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                    id, operation_type, state, metadata_json, created_at, updated_at
                 ) VALUES (?1, 'document_assets_batch', 'PROCESSING', ?2, 1, 1)",
                rusqlite::params![
                    operation_id,
                    serde_json::json!({
                        "documentId": "document-before-transaction",
                        "expectedAssetCount": 1
                    })
                    .to_string()
                ],
            )
            .unwrap();

        let blob = storage
            .store_blob_with_parent(
                Cursor::new(b"orphaned extracted document asset".to_vec()),
                1024 * 1024,
                Some(operation_id),
            )
            .unwrap();

        assert!(storage.root_dir().join(&blob.relative_path).exists());
        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup should recover interrupted document assets");

        let blob_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();

        assert!(!blob_exists, "orphan asset blob metadata should be removed");
        assert!(
            !recovered.root_dir().join(&blob.relative_path).exists(),
            "orphan asset file should be removed"
        );

        let parent_state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = ?1",
                [operation_id],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(parent_state, "COMPLETED");
    }

    #[test]
    fn startup_recovery_retires_replaced_blobs_and_preserves_shared_assets() {
        let (directory, mut storage) = storage();
        let operation_id = "document-assets-shared-blob-test";
        let replaced_blob = storage
            .store_blob(Cursor::new(b"old asset no longer referenced".to_vec()))
            .unwrap();

        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                    id, operation_type, state, metadata_json, created_at, updated_at
                 ) VALUES (?1, 'document_assets_batch', 'COMMITTING', ?2, 1, 1)",
                rusqlite::params![
                    operation_id,
                    serde_json::json!({
                        "documentId": "interrupted-document",
                        "replacedAssetHashes": [replaced_blob.sha256]
                    })
                    .to_string()
                ],
            )
            .unwrap();

        let blob = storage
            .store_blob_with_parent(
                Cursor::new(b"asset blob shared by an attachment".to_vec()),
                1024 * 1024,
                Some(operation_id),
            )
            .unwrap();

        let chat = storage.create_chat("shared asset").unwrap();
        let version = storage
            .create_attachment_version(None, &blob.sha256, "shared-image.png", "png", "image/png")
            .unwrap();
        storage
            .add_attachment_reference(&chat.id, &version.id, None, "composer", 0)
            .unwrap();

        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup recovery should preserve shared asset blobs");

        let blob_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&blob.sha256],
                |row| row.get(0),
            )
            .unwrap();

        assert!(blob_exists, "blob referenced by an attachment must remain");
        assert!(recovered.root_dir().join(&blob.relative_path).exists());

        let replaced_blob_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [&replaced_blob.sha256],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            !replaced_blob_exists,
            "replaced assets with no remaining references must be removed"
        );
        assert!(
            !recovered
                .root_dir()
                .join(&replaced_blob.relative_path)
                .exists()
        );

        let parent_state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = ?1",
                [operation_id],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(parent_state, "COMPLETED");
    }

    #[test]
    fn startup_recovery_removes_blob_left_by_failed_final_metadata_commit() {
        let (directory, mut storage) = storage();
        let batch_id = "document-assets-final-blob-commit-failure";
        storage
            .connection()
            .execute(
                "INSERT INTO storage_operations (
                id, operation_type, state, metadata_json, created_at, updated_at
             ) VALUES (?1, 'document_assets_batch', 'PROCESSING', ?2, 1, 1)",
                rusqlite::params![
                    batch_id,
                    serde_json::json!({ "documentId": "interrupted-document" }).to_string()
                ],
            )
            .unwrap();
        storage
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_blob_metadata_insert
             BEFORE INSERT ON blobs
             BEGIN SELECT RAISE(ABORT, 'forced final blob metadata failure'); END;",
            )
            .unwrap();

        let result = storage.store_blob_with_parent(
            Cursor::new(b"physical blob committed before metadata failure".to_vec()),
            1024 * 1024,
            Some(batch_id),
        );
        assert!(
            result.is_err(),
            "the trigger must force the final blobs INSERT to fail"
        );

        let (hash, target_path, child_state): (Option<String>, Option<String>, String) = storage
            .connection()
            .query_row(
                "SELECT blob_sha256, target_path, state FROM storage_operations
                 WHERE operation_type = 'store_blob'
                 ORDER BY created_at DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        let hash = hash.expect("child SHA must be durable before the file rename");
        let relative = target_path.expect("target path must be durable before rename");
        assert_eq!(child_state, "COMMITTING");
        assert!(
            storage.root_dir().join(&relative).exists(),
            "the test must reach the physical-orphan crash window"
        );
        let row_exists: bool = storage
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [hash.clone()],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            !row_exists,
            "the forced failure must roll back the blobs metadata row"
        );

        storage
            .connection()
            .execute_batch("DROP TRIGGER fail_blob_metadata_insert;")
            .unwrap();
        drop(storage);

        let recovered = Storage::initialize(&directory.0)
            .expect("startup should reconcile the ambiguous child blob commit");
        assert!(
            !recovered.root_dir().join(&relative).exists(),
            "unregistered physical blob must be removed"
        );
        let row_exists: bool = recovered
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                [hash],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!row_exists);
        let parent_state: String = recovered
            .connection()
            .query_row(
                "SELECT state FROM storage_operations WHERE id = ?1",
                [batch_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(parent_state, "COMPLETED");
    }
}
