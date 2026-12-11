// Read-only candidate selection. Scope is constructed exclusively by native callers;
// a requested document may only narrow the native set.
use rusqlite::{Connection, params};
use serde_json::{Value, json};

const LIMIT: i64 = 40;
const FRAME_BUDGET: usize = 2 * 1024 * 1024;

// Stage summaries contain counts and states only. The legacy schema has no stage ledger.
pub(crate) fn coverage(db: &Connection, doc: &str) -> Result<Value, String> {
    let version: i64 = db
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut stages = json!({});
    let has_assets: bool = version >= 9 && db.query_row("SELECT EXISTS(SELECT 1 FROM document_assets WHERE document_id=?1 AND asset_type='image')", [doc], |r| r.get::<_,bool>(0)).map_err(|e|e.to_string())?;
    for stage in ["extraction", "ocr", "vision"] {
        if version < 9 {
            stages[stage] = json!("unknown");
            continue;
        }
        let row = super::file_engine::inspect(db, doc, stage)?;
        let completed = row["completed"].as_i64().unwrap_or(0);
        let state = match row["status"].as_str() {
            Some("completed") if stage != "extraction" && row["expected"] == 0 => "not-applicable",
            Some("completed") => "completed",
            Some("unsupported") => "unsupported",
            _ if completed > 0 => "partial",
            Some("failed") => "failed",
            Some("pending")
                if stage != "extraction" && !has_assets && stages["extraction"] == "completed" =>
            {
                "not-applicable"
            }
            _ => "unfinished",
        };
        stages[stage] = json!(state);
    }
    Ok(stages)
}

// Native V9 writes record the embedding configuration and chunk identity in
// the stage ledger. Legacy documents use the existing model/dimension contract.
fn valid_embedding(db: &Connection) -> Result<String, String> {
    let version: i64 = db
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut predicate = String::from("e.model_name='nomic-embed-text:latest' AND e.dimensions=768
        AND length(e.vector)=3072 AND e.vector=v.embedding AND vec_distance_cosine(e.vector,e.vector) BETWEEN -0.001 AND 0.001");
    if version >= 9 {
        predicate.push_str(" AND (NOT EXISTS (SELECT 1 FROM document_processing_stages s
            WHERE s.document_id=c.document_id AND s.stage='vectorIndex') OR EXISTS (
            SELECT 1 FROM document_processing_units u WHERE u.document_id=c.document_id AND u.stage='vectorIndex'
            AND u.ordinal=c.ordinal AND u.config='nomic-768-v1' AND u.status='completed'
            AND json_extract(u.locator_json,'$.chunkId')=c.id))");
    }
    Ok(predicate)
}

fn index_state(db: &Connection, doc: &str, through: i64) -> Result<Value, String> {
    let eligible: i64 = db
        .query_row(
            "SELECT count(*) FROM document_chunks WHERE document_id=?1 AND ordinal<=?2",
            params![doc, through],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let valid = valid_embedding(db)?;
    let counts = db.query_row(
        &format!(
            "SELECT count(*), EXISTS(SELECT 1 FROM document_embedding_jobs
        WHERE document_id=?1 AND model_name='nomic-embed-text:latest' AND status='failed')
        FROM document_chunks c JOIN embeddings e ON e.chunk_id=c.id
        JOIN document_vectors_nomic v ON v.chunk_id=c.id
        WHERE c.document_id=?1 AND c.ordinal<=?2 AND {valid}"
        ),
        params![doc, through],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
    );
    let (state, valid, reason) = match counts {
        Ok((n, failed)) => (
            if failed {
                "error"
            } else if n == 0 {
                "not-indexed"
            } else if n == eligible {
                "complete"
            } else {
                "partial"
            },
            Some(n),
            if failed {
                Some("index-job-failed")
            } else {
                None
            },
        ),
        Err(_) => ("error", None, Some("index-read-error")),
    };
    Ok(
        json!({"documentId":doc,"through":through,"model":"nomic-embed-text:latest",
        "config":super::file_engine::config("vectorIndex")?,"eligible":eligible,"valid":valid,"state":state,"reason":reason,
        "coverage":coverage(db,doc)?}),
    )
}

pub(crate) fn candidates(
    db: &Connection,
    sources: &[Value],
    input: &Value,
) -> Result<Value, String> {
    let requested = input
        .get("documentId")
        .map(|d| d.as_str().ok_or("Invalid retrieval document"))
        .transpose()?;
    let scoped: Vec<_> = sources
        .iter()
        .filter(|s| requested.is_none_or(|doc| s["documentId"] == doc))
        .cloned()
        .collect();
    if requested.is_some() && scoped.is_empty() {
        return Err("Document outside retrieval scope".into());
    }
    let sources = scoped.as_slice();
    let mut documents = std::collections::BTreeMap::new();
    for source in sources {
        let doc = source["documentId"]
            .as_str()
            .ok_or("Missing document revision")?;
        let through = source["through"]
            .as_i64()
            .ok_or("Missing chunk watermark")?;
        documents
            .entry((doc, through))
            .or_insert_with(Vec::new)
            .push(source);
    }
    let limit = if requested.is_some() {
        4
    } else {
        (LIMIT + 4 * documents.len().saturating_sub(1) as i64).min(128)
    };
    let mut indexes = Vec::new();
    for ((doc, through), aliases) in documents {
        let mut state = index_state(db, doc, through)?;
        state["sources"] = json!(aliases);
        indexes.push(state);
    }
    let available = indexes
        .iter()
        .any(|s| s["valid"].as_i64().is_some_and(|n| n > 0));
    let scope = serde_json::to_string(sources).map_err(|e| e.to_string())?;
    let base = "WITH allowed AS (
        SELECT json_extract(value,'$.documentId') AS doc,
               max(json_extract(value,'$.through')) AS through
        FROM json_each(?1) GROUP BY doc
    ) ";
    let valid = valid_embedding(db)?;
    let vector_filter = format!(
        "EXISTS (SELECT 1 FROM embeddings e JOIN document_vectors_nomic v ON v.chunk_id=e.chunk_id
        WHERE e.chunk_id=c.id AND {valid})"
    );
    let mode = input["mode"].as_str().ok_or("Missing retrieval mode")?;
    let (sql, argument) = match mode {
        "lexical" => {
            let query = input["query"].as_str().ok_or("Invalid retrieval query")?;
            // Remove question glue before building the same escaped FTS5 OR
            // expression used by the legacy storage path. Keep identifiers,
            // numbers and compound terms, including Ukrainian text.
            let query = query
                .split_whitespace()
                .filter(|term| {
                    let word = term
                        .trim_matches(|c: char| !c.is_alphanumeric())
                        .to_lowercase();
                    !word.is_empty()
                        && !matches!(
                            word.as_str(),
                            "compare"
                                | "document"
                                | "documents"
                                | "file"
                                | "files"
                                | "please"
                                | "my"
                                | "from"
                                | "порівняй"
                                | "зістав"
                                | "файлі"
                                | "файлах"
                                | "файлів"
                                | "документах"
                                | "документі"
                                | "the"
                                | "a"
                                | "an"
                                | "is"
                                | "are"
                                | "was"
                                | "were"
                                | "of"
                                | "in"
                                | "to"
                                | "what"
                                | "which"
                                | "where"
                                | "find"
                                | "search"
                                | "and"
                                | "or"
                                | "у"
                                | "в"
                                | "на"
                                | "з"
                                | "із"
                                | "та"
                                | "і"
                                | "й"
                                | "що"
                                | "де"
                                | "який"
                                | "яка"
                                | "яке"
                                | "які"
                                | "знайди"
                                | "шукай"
                                | "будь"
                                | "ласка"
                        )
                })
                .collect::<Vec<_>>()
                .join(" ");
            let terms = super::processing::build_fts_query(&query);
            if terms.is_empty() {
                return Ok(
                    json!({"hits":[],"vectorAvailable":available,"omitted":0,"candidateLimit":limit,"indexes":indexes}),
                );
            }
            (format!("{base} SELECT c.id,c.document_id,c.ordinal,c.chunk_type,c.content,c.section_id,
                s.title,c.metadata_json,s.metadata_json,c.start_offset,c.end_offset,bm25(chunk_search),CASE WHEN json_type(c.metadata_json,'$.page')='integer' THEN json_extract(c.metadata_json,'$.page') END
                FROM chunk_search JOIN document_chunks c ON c.id=chunk_search.chunk_id
                JOIN allowed a ON a.doc=c.document_id AND c.ordinal<=a.through
                LEFT JOIN document_sections s ON s.id=c.section_id AND s.document_id=c.document_id
                WHERE chunk_search MATCH ?2 ORDER BY bm25(chunk_search),c.id LIMIT ?3"),
                rusqlite::types::Value::Text(terms))
        }
        "vector" => {
            let vector: Vec<f32> = serde_json::from_value(input["vector"].clone())
                .map_err(|_| "Invalid query vector")?;
            if vector.len() != 768
                || vector.iter().any(|v| !v.is_finite())
                || !vector.iter().any(|v| *v != 0.0)
            {
                return Err("Invalid query vector dimensions or norm".into());
            }
            let bytes: Vec<u8> = vector.iter().flat_map(|v| v.to_le_bytes()).collect();
            (format!("{base} SELECT c.id,c.document_id,c.ordinal,c.chunk_type,c.content,c.section_id,
                s.title,c.metadata_json,s.metadata_json,c.start_offset,c.end_offset,v.distance,CASE WHEN json_type(c.metadata_json,'$.page')='integer' THEN json_extract(c.metadata_json,'$.page') END
                FROM document_vectors_nomic v JOIN document_chunks c ON c.id=v.chunk_id
                LEFT JOIN document_sections s ON s.id=c.section_id AND s.document_id=c.document_id
                WHERE v.embedding MATCH ?2 AND k=?3 AND v.chunk_id IN (
                    SELECT c.id FROM document_chunks c JOIN allowed a ON a.doc=c.document_id AND c.ordinal<=a.through
                    WHERE {vector_filter})
                ORDER BY distance"), rusqlite::types::Value::Blob(bytes))
        }
        _ => return Err("Unknown retrieval mode".into()),
    };
    let mut statement = db.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows = statement
        .query(params![scope, argument, limit])
        .map_err(|e| e.to_string())?;
    let mut hits = Vec::new();
    let mut omitted = 0;
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let get = |i| row.get::<_, String>(i).map_err(|e| e.to_string());
        let doc = get(1)?;
        let ordinal = row.get::<_, i64>(2).map_err(|e| e.to_string())?;
        let metadata = |i| -> Result<Value, String> {
            let raw: Option<String> = row.get(i).map_err(|e| e.to_string())?;
            raw.map(|s| {
                serde_json::from_str(&s).map_err(|e| format!("Invalid source locator: {e}"))
            })
            .transpose()
            .map(|v| v.unwrap_or(Value::Null))
        };
        let mut aliases: Vec<_> = sources
            .iter()
            .filter(|s| {
                s["documentId"] == doc && s["through"].as_i64().is_some_and(|n| ordinal <= n)
            })
            .collect();
        aliases.sort_by_key(|s| s.to_string());
        aliases.dedup();
        if aliases.is_empty() {
            return Err("Candidate outside native retrieval scope".into());
        }
        // Older PDF caches contain single-word chunks. Return their neighboring
        // native records, never a synthetic string falsely attributed to one ID.
        let page: Option<i64> = row.get(12).map_err(|e| e.to_string())?;
        let mut passage = Vec::new();
        if let Some(page) = page.filter(|_| get(3).ok().as_deref() == Some("text")) {
            let through = aliases
                .iter()
                .filter_map(|s| s["through"].as_i64())
                .min()
                .unwrap_or(ordinal);
            let mut query = db
                .prepare_cached(
                    "SELECT id,ordinal,content,section_id,metadata_json,start_offset,end_offset
                FROM document_chunks WHERE document_id=?1 AND ordinal BETWEEN ?2 AND ?3
                AND ordinal<=?4 AND chunk_type='text' AND json_extract(metadata_json,'$.page')=?5
                ORDER BY ordinal",
                )
                .map_err(|e| e.to_string())?;
            let neighbors = query
                .query_map(
                    params![doc, (ordinal - 12).max(0), ordinal + 12, through, page],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, Option<i64>>(5)?,
                            r.get::<_, Option<i64>>(6)?,
                        ))
                    },
                )
                .map_err(|e| e.to_string())?;
            for neighbor in neighbors {
                let (id, ordinal, text, section, locator, start, end) =
                    neighbor.map_err(|e| e.to_string())?;
                passage.push(json!({"chunkId":id,"ordinal":ordinal,"content":text,"sectionId":section,
                    "locator":locator.map(|s|serde_json::from_str::<Value>(&s)).transpose().map_err(|e|e.to_string())?,
                    "startOffset":start,"endOffset":end}));
            }
        }
        let hit = json!({"chunkId":get(0)?,"documentId":doc,"ordinal":ordinal,"kind":get(3)?,
            "content":get(4)?,"sectionId":row.get::<_,Option<String>>(5).map_err(|e|e.to_string())?,
            "sectionTitle":row.get::<_,Option<String>>(6).map_err(|e|e.to_string())?,
            "locator":metadata(7)?,"sectionLocator":metadata(8)?,
            "startOffset":row.get::<_,Option<i64>>(9).map_err(|e|e.to_string())?,
            "endOffset":row.get::<_,Option<i64>>(10).map_err(|e|e.to_string())?,
            "passage":passage,"score":row.get::<_,f64>(11).map_err(|e|e.to_string())?,"sources":aliases});
        let size = hit.to_string().len();
        if bytes + size > FRAME_BUDGET {
            omitted += 1;
            continue;
        }
        bytes += size;
        hits.push(hit);
    }
    Ok(
        json!({"hits":hits,"vectorAvailable":available,"omitted":omitted,"candidateLimit":limit,"indexes":indexes}),
    )
}
