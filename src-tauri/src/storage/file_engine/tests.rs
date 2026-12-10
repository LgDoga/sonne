use super::*;
use std::fs;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sonne-file-v2-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// A fresh directory is mandatory. Copy a synthetic v8 database after closing
// its last writer, so a WAL file never has to be copied independently.
pub(crate) fn prepare_copy(source: &Path, dest: &Path) -> Storage {
    let original = Storage::initialize(source).unwrap();
    assert_eq!(schema(&original).unwrap(), 8);
    drop(original);
    fs::create_dir(dest).expect("destination must be new");
    fs::create_dir(dest.join("storage")).unwrap();
    fs::copy(
        source.join("storage/sonne.db"),
        dest.join("storage/sonne.db"),
    )
    .unwrap();
    let mut db = Storage::initialize(dest).unwrap();
    let tx = db.connection.transaction().unwrap();
    let old: String = tx
        .query_row(
            "SELECT value FROM storage_metadata WHERE key='schema_version'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(old, "8");
    tx.execute_batch(include_str!("../migrations/009_file_stages.sql"))
        .unwrap();
    let integrity: String = tx
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
    assert!(
        !tx.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
    tx.commit().unwrap();
    assert_eq!(schema(&Storage::initialize(source).unwrap()).unwrap(), 8);
    assert_eq!(schema(&db.open_worker().unwrap()).unwrap(), 9);
    db
}

#[test]
#[ignore = "explicitly prepare a new synthetic desktop fixture"]
fn prepare_v9_fixture() {
    let temp = Fixture::new();
    let dest = std::env::var_os("SONNE_BLOCK2_FIXTURE_DIR").expect("Set a new fixture directory");
    drop(prepare_copy(&temp.0.join("original"), Path::new(&dest)));
}

pub(crate) fn attachment(db: &mut Storage, chat: &str) -> Identity {
    let blob = db.store_blob(&b"fixture text"[..]).unwrap();
    let version = db
        .create_attachment_version(None, &blob.sha256, "source.txt", "txt", "text/plain")
        .unwrap();
    let reference_id = db
        .add_attachment_reference(chat, &version.id, None, "composer", 0)
        .unwrap();
    Identity {
        archive_entry_id: None,
        chat_id: chat.into(),
        reference_id,
        attachment_version_id: version.id,
        version_number: version.version_number,
    }
}
fn unit(n: i64, text: &str) -> Unit {
    serde_json::from_value(json!({"ordinal":n,"text":text,"locator":{"page":1}})).unwrap()
}
#[test]
fn shared_document_resumes_idempotently_after_deleting_one_chat() {
    let temp = Fixture::new();
    let mut db = prepare_copy(&temp.0.join("original"), &temp.0.join("copy"));
    let a = db.create_chat("A").unwrap().id;
    let b = db.create_chat("B").unwrap().id;
    let first = attachment(&mut db, &a);
    let second = attachment(&mut db, &b);
    assert_eq!(
        first.resolve(&db).unwrap().document,
        second.resolve(&db).unwrap().document
    );
    assert!(
        Identity {
            chat_id: a.clone(),
            ..second.clone()
        }
        .resolve(&db)
        .is_err()
    );
    let source = first.resolve(&db).unwrap();
    let doc = &source.document;
    let (old, _) = claim(&mut db, doc, "extraction").unwrap();
    for _ in 0..2 {
        commit_batch(
            &mut db,
            &source,
            "extraction",
            old,
            &temp.0,
            vec![unit(0, "alpha")],
        )
        .unwrap();
    }
    assert!(
        commit_batch(
            &mut db,
            &source,
            "extraction",
            old,
            &temp.0,
            vec![unit(0, "other")]
        )
        .is_err()
    );
    finish(
        &mut db,
        doc,
        "extraction",
        old,
        None,
        "interrupted",
        Some("test interruption"),
    )
    .unwrap();
    assert!(db.delete_chat(&a).unwrap());
    assert!(first.resolve(&db).is_err());
    let source = second.resolve(&db).unwrap();
    let (current, cursor) = claim(&mut db, doc, "extraction").unwrap();
    assert_eq!(cursor, 1);
    assert!(
        commit_batch(
            &mut db,
            &source,
            "extraction",
            old,
            &temp.0,
            vec![unit(1, "stale")]
        )
        .is_err()
    );
    assert!(
        commit_batch(
            &mut db,
            &source,
            "extraction",
            current,
            &temp.0,
            vec![unit(1, "rollback"), unit(3, "gap")]
        )
        .is_err()
    );
    assert_eq!(
        inspect(db.connection(), doc, "extraction").unwrap()["processed"],
        1
    );
    commit_batch(
        &mut db,
        &source,
        "extraction",
        current,
        &temp.0,
        vec![unit(1, "beta")],
    )
    .unwrap();
    finish(
        &mut db,
        doc,
        "extraction",
        current,
        Some(2),
        "completed",
        None,
    )
    .unwrap();
    assert_eq!(
        inspect(db.connection(), doc, "textIndex").unwrap()["status"],
        "completed"
    );
    let chunks: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM document_chunks WHERE document_id=?1",
            [doc],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(chunks, 2);
}

#[test]
fn migration_failure_rolls_back_both_markers_and_tables() {
    let temp = Fixture::new();
    let source = temp.0.join("original");
    drop(Storage::initialize(&source).unwrap());
    let copy = temp.0.join("copy.db");
    fs::copy(source.join("storage/sonne.db"), &copy).unwrap();
    let mut conn = Connection::open(copy).unwrap();
    let tx = conn.transaction().unwrap();
    tx.execute_batch(include_str!("../migrations/009_file_stages.sql"))
        .unwrap();
    assert!(
        tx.execute_batch("INSERT INTO no_such_table VALUES (1)")
            .is_err()
    );
    tx.rollback().unwrap();
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 8);
    assert!(
        !conn
            .prepare("SELECT 1 FROM sqlite_master WHERE name='document_processing_stages'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    let version: String = conn
        .query_row(
            "SELECT value FROM storage_metadata WHERE key='schema_version'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(version, "8");
}

#[test]
fn recovery_skips_live_owners_and_preserves_the_committed_cursor() {
    let temp = Fixture::new();
    let mut db = prepare_copy(&temp.0.join("original"), &temp.0.join("copy"));
    let chat = db.create_chat("resume").unwrap().id;
    let id = attachment(&mut db, &chat);
    let source = id.resolve(&db).unwrap();
    let doc = &source.document;
    let lock = try_own(db.root_dir(), doc, "extraction").unwrap().unwrap();
    let (generation, _) = claim(&mut db, doc, "extraction").unwrap();
    commit_batch(
        &mut db,
        &source,
        "extraction",
        generation,
        &temp.0,
        vec![unit(0, "first")],
    )
    .unwrap();
    recover_stages(db.connection(), db.root_dir()).unwrap();
    assert_eq!(
        inspect(db.connection(), doc, "extraction").unwrap()["status"],
        "running"
    );
    fence_cancel(db.connection(), doc, "extraction", generation).unwrap();
    assert!(
        commit_batch(
            &mut db,
            &source,
            "extraction",
            generation,
            &temp.0,
            vec![unit(1, "late")]
        )
        .is_err()
    );
    drop(lock);
    recover_stages(db.connection(), db.root_dir()).unwrap();
    let interrupted = inspect(db.connection(), doc, "extraction").unwrap();
    assert_eq!(interrupted["status"], "interrupted");
    assert_eq!(interrupted["processed"], 1);
    let (next, cursor) = claim(&mut db, doc, "extraction").unwrap();
    assert!(next > generation);
    assert_eq!(cursor, 1);
    commit_batch(
        &mut db,
        &source,
        "extraction",
        next,
        &temp.0,
        vec![unit(1, "second")],
    )
    .unwrap();
    finish(&mut db, doc, "extraction", next, Some(2), "completed", None).unwrap();
}

#[test]
fn message_update_waits_for_an_existing_wal_writer_before_reading() {
    use std::sync::mpsc;
    use std::time::Duration;
    let dir = Fixture::new();
    let mut db = prepare_copy(&dir.0.join("original"), &dir.0.join("copy"));
    let chat = db.create_chat("contention fixture").unwrap().id;
    let msg = db
        .save_message(&chat, "user", "source", None, None, None)
        .unwrap();
    let mut worker = db.open_worker().unwrap();
    let (ready, locked) = mpsc::channel();
    std::thread::scope(|threads| {
        threads.spawn(move || {
            let tx = worker
                .connection
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            tx.execute(
                "UPDATE chats SET updated_at=updated_at+1 WHERE id=?1",
                [chat],
            )
            .unwrap();
            ready.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            tx.commit().unwrap();
        });
        locked.recv().unwrap();
        let updated = db
            .update_message(&msg.id, "updated", None, None, None)
            .unwrap();
        assert_eq!(updated.content, "updated");
    });
}

#[test]
fn nested_preview_resolves_current_entry_without_root_text_cache() {
    use std::io::{Cursor, Write};
    fn archive(path: &str, bytes: &[u8]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
        zip.finish().unwrap().into_inner()
    }
    let dir = Fixture::new();
    let mut db = prepare_copy(&dir.0.join("original"), &dir.0.join("copy"));
    let chat = db.create_chat("archive fixture").unwrap().id;
    let other = attachment(&mut db, &chat);
    let data = archive(
        "folder/inner.zip",
        &archive("data/value.txt", b"nested fixture"),
    );
    let blob = db.store_blob(data.as_slice()).unwrap();
    let version = db
        .create_attachment_version(None, &blob.sha256, "outer.zip", "zip", "application/zip")
        .unwrap();
    let reference = db
        .add_attachment_reference(&chat, &version.id, None, "composer", 1)
        .unwrap();
    crate::storage::archive::index_imported_archive(&mut db, &blob.sha256, "outer.zip", "zip")
        .unwrap();
    let entry: String = db
        .connection
        .query_row(
            "SELECT id FROM archive_entries WHERE entry_path='data/value.txt'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let foreign_bytes = archive("data/value.txt", b"foreign fixture");
    let foreign_blob = db.store_blob(foreign_bytes.as_slice()).unwrap();
    crate::storage::archive::index_imported_archive(
        &mut db,
        &foreign_blob.sha256,
        "other.zip",
        "zip",
    )
    .unwrap();
    let foreign_entry: String = db
        .connection
        .query_row(
            "SELECT e.id FROM archive_entries e JOIN extracted_documents d ON d.id=e.document_id
        WHERE d.blob_sha256=?1 AND e.entry_path='data/value.txt'",
            [&foreign_blob.sha256],
            |row| row.get(0),
        )
        .unwrap();
    let member = Identity {
        chat_id: chat,
        reference_id: reference,
        attachment_version_id: version.id,
        version_number: version.version_number,
        archive_entry_id: Some(entry.clone()),
    };
    let source = member.resolve(&db).unwrap();
    assert_eq!(source.name, "outer.zip!/folder/inner.zip!/data/value.txt");
    assert!(
        Identity {
            archive_entry_id: Some(foreign_entry),
            ..member.clone()
        }
        .resolve(&db)
        .is_err()
    );
    assert!(
        Identity {
            version_number: member.version_number + 1,
            ..member.clone()
        }
        .resolve(&db)
        .is_err()
    );
    assert_eq!(source.extension, "txt");
    assert_eq!(std::fs::read(source.path).unwrap(), b"nested fixture");
    assert!(
        Identity {
            archive_entry_id: Some(entry),
            ..other
        }
        .resolve(&db)
        .is_err()
    );
}
