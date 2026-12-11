// Source access for a single chat attempt. Node can select an item by position
// only within the exact immutable references authorized when the attempt began.
use crate::storage::{
    Storage,
    file_engine::{self, Identity},
};
use rusqlite::params;
use serde_json::{Value, json};

pub(super) fn inventory(db: &Storage, identity: &Identity) -> Result<(Value, i64), String> {
    let source = identity.resolve(db)?;
    let extraction = file_engine::inspect(db.connection(), &source.document, "extraction")?;
    let partial = extraction["status"] != "completed";
    if partial && extraction["status"] != "failed" && extraction["status"] != "unsupported" {
        return Err("Document extraction has not settled".into());
    }
    let (pages,distinct,last):(i64,i64,i64)=db.connection().query_row("SELECT count(*),count(DISTINCT json_extract(locator_json,'$.page')),COALESCE(max(json_extract(locator_json,'$.page')),0)
        FROM document_processing_units WHERE document_id=?1 AND stage='extraction' AND config=?2 AND json_extract(locator_json,'$.role')='page-end' AND json_extract(locator_json,'$.page')>=1",
        params![source.document,file_engine::VERSION],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
    let images: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM document_assets WHERE document_id=?1 AND asset_type='image' AND COALESCE(json_extract(metadata_json,'$.role'),'')!='rendered-page'",
            [&source.document],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !partial && source.extension == "pdf" && (pages == 0 || pages != distinct || pages != last) {
        return Err("PDF has no confirmed page inventory".into());
    }
    let through: i64 = db
        .connection()
        .query_row(
            "SELECT COALESCE(max(ordinal),-1) FROM document_chunks WHERE document_id=?1",
            [&source.document],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let raster_occurrences: i64 = db.connection().query_row(
        "SELECT count(*) FROM document_processing_units WHERE document_id=?1 AND stage='extraction'
         AND config=?2 AND json_extract(locator_json,'$.role')='raster-occurrence'",
        params![source.document,file_engine::VERSION], |r| r.get(0)).map_err(|e|e.to_string())?;
    Ok((
        json!({"partialInventory":partial,"coverage":crate::storage::retrieval::coverage(db.connection(), &source.document)?,"versionNumber":identity.version_number,"archiveEntryId":identity.archive_entry_id,"name":source.name,"format":source.extension,"pages":pages,"images":images,"rasterOccurrences":raster_occurrences,"revision":[identity.chat_id,identity.reference_id,identity.attachment_version_id,source.document,through]}),
        through,
    ))
}

pub(super) fn read(
    db: &Storage,
    identity: &Identity,
    through: i64,
    params: &Value,
) -> Result<Value, String> {
    let source = identity.resolve(db)?;
    let doc = source.document;
    let part = params["part"].as_str().ok_or("Missing report part")?;
    let item = params["item"]
        .as_i64()
        .filter(|v| *v >= 0)
        .ok_or("Invalid report item")?;
    let after = params["after"]
        .as_i64()
        .filter(|v| *v >= -1)
        .ok_or("Invalid report cursor")?;
    if part == "tree" {
        let mut stmt = db.connection().prepare("SELECT ordinal,json_extract(locator_json,'$.entryPath'),status
            FROM document_processing_units WHERE document_id=?1 AND stage='extraction' AND config=?2 AND ordinal>?3
            AND json_extract(locator_json,'$.role')='entry-end' ORDER BY ordinal LIMIT 32").map_err(|e|e.to_string())?;
        let records = stmt
            .query_map(params![doc, file_engine::VERSION, after], |r| {
                Ok(json!({
                    "ordinal":r.get::<_,i64>(0)?, "kind":"entry", "text":r.get::<_,String>(1)?,
                    "entryStatus":r.get::<_,String>(2)?, "offset":null, "y":null
                }))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        return Ok(
            json!({"rows":records,"done":records.len()<32,"name":null,"paragraph":null,"slide":null,"page":null}),
        );
    }
    let (asset, name, location, source_description) = if part == "image" {
        let (id,name,loc,description):(String,Option<String>,String,Option<String>)=db.connection().query_row("SELECT a.id,a.file_name,COALESCE(s.metadata_json,'{}'),
            (SELECT c.content FROM document_chunks c WHERE c.document_id=a.document_id AND c.section_id=a.section_id AND c.chunk_type='text' AND c.ordinal<=?3 ORDER BY c.ordinal LIMIT 1) FROM document_assets a LEFT JOIN document_sections s ON a.section_id=s.id
          WHERE a.document_id=?1 AND a.asset_type='image' AND COALESCE(json_extract(a.metadata_json,'$.role'),'')!='rendered-page' ORDER BY a.ordinal,a.id LIMIT 1 OFFSET ?2",params![doc,item,through],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"Image outside report inventory")?;
        (
            Some(id),
            name,
            serde_json::from_str::<Value>(&loc).map_err(|_| "Invalid asset locator")?,
            description,
        )
    } else if matches!(part, "page" | "text") {
        (None, None, Value::Null, None)
    } else {
        return Err("Unknown report part".into());
    };
    // Existing v9 caches may contain an individual PDF.js word per chunk.
    // Use canonical ordinal order, and keep page/source scope inside the query.
    let mut stmt=db.connection().prepare("SELECT c.ordinal,c.chunk_type,c.content,json_extract(c.metadata_json,'$.transform[5]'),
        json_extract(c.metadata_json,'$.offset'), COALESCE(json_extract(c.metadata_json,'$.entryPath'),json_extract(c.metadata_json,'$.source.entryPath')),c.id,c.section_id,c.metadata_json,c.start_offset,c.end_offset FROM document_chunks c WHERE c.document_id=?1 AND c.ordinal>?2 AND c.ordinal<=?6 AND (
        (?3='text' AND (c.chunk_type NOT IN ('image_description','image_ocr') OR json_extract(c.metadata_json,'$.source.role')='rendered-page')) OR
        (?3='page' AND COALESCE(json_extract(c.metadata_json,'$.page'),json_extract(c.metadata_json,'$.source.page'),
          (SELECT json_extract(a.metadata_json,'$.page') FROM document_assets a WHERE a.document_id=c.document_id AND a.id=json_extract(c.metadata_json,'$.assetId')))=?4) OR
        (?3='image' AND json_extract(c.metadata_json,'$.assetId')=?5 AND c.chunk_type IN ('image_description','image_ocr')))
        ORDER BY c.ordinal LIMIT 32").map_err(|e|e.to_string())?;
    let mut rows = stmt
        .query(params![doc, after, part, item, asset, through])
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    let mut bytes = 0;
    let mut limited = false;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let content: String = row.get(2).map_err(|e| e.to_string())?;
        let locator: Option<String> = row.get(8).map_err(|e| e.to_string())?;
        let record = json!({"chunkId":row.get::<_,String>(6).map_err(|e|e.to_string())?,
            "sectionId":row.get::<_,Option<String>>(7).map_err(|e|e.to_string())?,
            "locator":locator.map(|s|serde_json::from_str::<Value>(&s)).transpose().map_err(|e|e.to_string())?,
            "startOffset":row.get::<_,Option<i64>>(9).map_err(|e|e.to_string())?,
            "endOffset":row.get::<_,Option<i64>>(10).map_err(|e|e.to_string())?,
            "ordinal":row.get::<_,i64>(0).map_err(|e|e.to_string())?,"kind":row.get::<_,String>(1).map_err(|e|e.to_string())?,"text":content,"entryPath":row.get::<_,Option<String>>(5).map_err(|e|e.to_string())?,"y":row.get::<_,Option<f64>>(3).map_err(|e|e.to_string())?,"offset":row.get::<_,Option<i64>>(4).map_err(|e|e.to_string())?});
        let size = record.to_string().len();
        if size > 2 * 1024 * 1024 {
            return Err("An evidence record exceeds the report transport limit".into());
        }
        if !items.is_empty() && bytes + size > 256 * 1024 {
            limited = true;
            break;
        }
        bytes += size;
        items.push(record);
    }
    Ok(
        json!({"rows":items,"done":!limited && items.len()<32,"name":name,"sourceDescription":source_description,"paragraph":location["paragraph"],"slide":location["slideNumber"],"page":location["page"]}),
    )
}

#[cfg(test)]
mod file_engine_report_tests {
    use super::*;
    use crate::storage::file_engine::tests::prepare_copy;
    use uuid::Uuid;

    struct Directory(std::path::PathBuf);
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn ordered_read_uses_cached_v9_page_text_and_exact_reference() {
        let dir = Directory(std::env::temp_dir().join(format!("sonne-report-{}", Uuid::new_v4())));
        std::fs::create_dir(&dir.0).unwrap();
        let mut db = prepare_copy(&dir.0.join("source"), &dir.0.join("copy"));
        let chat = db.create_chat("report").unwrap().id;
        let other = db.create_chat("other").unwrap().id;
        let blob = db.store_blob(&b"synthetic fixture"[..]).unwrap();
        let version = db
            .create_attachment_version(None, &blob.sha256, "source.pdf", "pdf", "application/pdf")
            .unwrap();
        let reference = db
            .add_attachment_reference(&chat, &version.id, None, "composer", 0)
            .unwrap();
        let identity = Identity {
            archive_entry_id: None,
            chat_id: chat,
            reference_id: reference,
            attachment_version_id: version.id,
            version_number: version.version_number,
        };
        let src = identity.resolve(&db).unwrap();
        let (generation, _) = file_engine::claim(&mut db, &src.document, "extraction").unwrap();
        let mut units = Vec::new();
        for page in 1..=6 {
            for piece in ["Title", "сторінки", "DIGITAL-PDF-PAGE"] {
                units.push(serde_json::from_value(json!({"ordinal":units.len(),"text":format!("{piece} {page}"),"locator":{"page":page}})).unwrap());
            }
            units.push(
                serde_json::from_value(
                    json!({"ordinal":units.len(),"locator":{"page":page,"role":"page-end"}}),
                )
                .unwrap(),
            );
        }
        let asset_id = format!("{}:extraction:{}", src.document, units.len());
        units.push(
            serde_json::from_value(json!({"ordinal":units.len(),"locator":{"page":1},
            "asset":{"original":true,"mime":"image/png","type":"image","name":"fixture.png"}}))
            .unwrap(),
        );
        let expected = units.len() as i64;
        file_engine::commit_batch(&mut db, &src, "extraction", generation, &dir.0, units).unwrap();
        file_engine::finish(
            &mut db,
            &src.document,
            "extraction",
            generation,
            Some(expected),
            "completed",
            None,
        )
        .unwrap();
        assert_eq!(inventory(&db, &identity).unwrap().0["pages"], 6);
        for page in 1..=6 {
            let ask = json!({"part":"page","item":page,"after":-1});
            let batch = read(&db, &identity, i64::MAX, &ask).unwrap();
            let rows = batch["rows"].as_array().unwrap();
            assert_eq!(rows.len(), 3);
            assert_eq!(rows[2]["text"], format!("DIGITAL-PDF-PAGE {page}"));
            let after = rows[2]["ordinal"].as_i64().unwrap();
            assert_eq!(
                read(
                    &db,
                    &identity,
                    i64::MAX,
                    &json!({"after":after,"part":"page","item":page})
                )
                .unwrap()["rows"],
                json!([])
            );
        }
        let wrong = Identity {
            chat_id: other,
            ..identity.clone()
        };
        assert!(
            read(
                &db,
                &wrong,
                i64::MAX,
                &json!({"part":"page","item":1,"after":-1})
            )
            .is_err()
        );

        let (generation, _) = file_engine::claim(&mut db, &src.document, "ocr").unwrap();
        let units = vec![serde_json::from_value(json!({"ordinal":0,"text":"OCR-OBSERVATION","locator":{"page":1,"assetId":asset_id}})).unwrap()];
        file_engine::commit_batch(&mut db, &src, "ocr", generation, &dir.0, units).unwrap();
        file_engine::finish(
            &mut db,
            &src.document,
            "ocr",
            generation,
            Some(2),
            "failed",
            Some("fixture partial"),
        )
        .unwrap();
        assert_eq!(
            inventory(&db, &identity).unwrap().0["coverage"]["ocr"],
            "partial"
        );

        let question = "Проаналізуй усі сторінки PDF";
        let turn = db
            .start_turn(
                &identity.chat_id,
                None,
                question,
                question,
                "",
                Some("sonne-gemma:latest"),
                Some("chat"),
            )
            .unwrap();
        let input=serde_json::from_value(json!({"taskId":turn.assistant_message.id,"systemPrompt":"Answer using the source","thinking":false,"images":[],
            "fileScoped":true,"reportSources":[{"referenceId":identity.reference_id,"attachmentVersionId":identity.attachment_version_id,"versionNumber":identity.version_number}]})).unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../agent-runtime");
        let mut node = std::process::Command::new("node");
        node.arg("--import")
            .arg(root.join("test/fixtures/file-transport.mjs"));
        let storage = std::sync::Arc::new(std::sync::Mutex::new(db));
        let service = crate::agent_runtime::AgentRuntimeService::spawn(
            node,
            &root.join("dist/index.js"),
            &dir.0,
            crate::ollama_scheduler::OllamaScheduler::default(),
            storage.clone(),
        )
        .unwrap();
        let reply = crate::agent_runtime::chat::generate(
            &service,
            input,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .unwrap();
        assert_eq!(reply["status"], "completed", "{reply}");
        let answer = reply["content"].as_str().unwrap();
        for n in 1..=6 {
            assert!(answer.contains(&format!("### Сторінка {n}")));
            assert!(answer.contains(&format!("DIGITAL-PDF-PAGE {n}")));
        }
        assert_eq!(
            std::fs::read_to_string(dir.0.join("agent-runtime/report-inferences.log"))
                .unwrap()
                .lines()
                .collect::<Vec<_>>(),
            vec!["1,2,3,4,5,6"]
        );
        let messages = storage
            .lock()
            .unwrap()
            .list_messages(&identity.chat_id)
            .unwrap();
        assert_eq!(messages.last().unwrap().content, answer);

        // Same physical file name, a new immutable version and a later turn.
        // Only the explicitly named historical revision reaches the real sidecar.
        let mut db = storage.lock().unwrap();
        let blob = db.store_blob(&b"unselected second revision"[..]).unwrap();
        let next = db
            .create_attachment_version(
                Some(&version.attachment_id),
                &blob.sha256,
                "source.pdf",
                "pdf",
                "application/pdf",
            )
            .unwrap();
        let reference = db
            .add_attachment_reference(&identity.chat_id, &next.id, None, "composer", 0)
            .unwrap();
        let newer = Identity {
            reference_id: reference,
            attachment_version_id: next.id,
            version_number: next.version_number,
            ..identity.clone()
        };
        let excluded = newer.resolve(&db).unwrap();
        let (g, _) = file_engine::claim(&mut db, &excluded.document, "extraction").unwrap();
        let units = vec![
            serde_json::from_value(
                json!({"ordinal":0,"text":"DIGITAL-PDF-PAGE 999","locator":{"page":1}}),
            )
            .unwrap(),
            serde_json::from_value(json!({"ordinal":1,"locator":{"page":1,"role":"page-end"}}))
                .unwrap(),
        ];
        file_engine::commit_batch(&mut db, &excluded, "extraction", g, &dir.0, units).unwrap();
        file_engine::finish(
            &mut db,
            &excluded.document,
            "extraction",
            g,
            Some(2),
            "completed",
            None,
        )
        .unwrap();
        let prompt = "Find DIGITAL-PDF-PAGE in source.pdf version 1";
        let turn = db
            .start_turn(
                &identity.chat_id,
                None,
                prompt,
                prompt,
                "",
                Some("sonne-gemma:latest"),
                Some("chat"),
            )
            .unwrap();
        let input=serde_json::from_value(json!({"taskId":turn.assistant_message.id,"systemPrompt":"Answer using the source","thinking":false,"images":[],
            "fileScoped":true,"targetedRetrieval":true,"reportSources":[{"referenceId":identity.reference_id,"attachmentVersionId":identity.attachment_version_id,"versionNumber":identity.version_number}]})).unwrap();
        drop(db);
        let reply = crate::agent_runtime::chat::generate(
            &service,
            input,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .unwrap();
        assert_eq!(reply["status"], "completed", "{reply}");
        assert_eq!(reply["metrics"]["strategy"], "targeted");
        assert_eq!(reply["metrics"]["retrieval"]["authorizedSources"], 1);
        let calls =
            std::fs::read_to_string(dir.0.join("agent-runtime/report-inferences.log")).unwrap();
        let targeted = calls
            .lines()
            .skip(1)
            .flat_map(|line| line.split(','))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        assert!(!targeted.is_empty());
        assert!(
            targeted
                .iter()
                .all(|n| ["1", "2", "3", "4", "5", "6"].contains(n))
        );
        assert!(
            reply["content"]
                .as_str()
                .unwrap()
                .contains("source.pdf (версія 1)")
        );
        assert!(!reply["content"].as_str().unwrap().contains("999"));
    }
}
