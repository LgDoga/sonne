-- The copy rehearsal owns BEGIN/COMMIT and checks both schema version markers.
CREATE TABLE document_processing_stages (
    document_id TEXT NOT NULL REFERENCES extracted_documents(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK(stage IN ('import','preview','extraction','ocr','vision','textIndex','vectorIndex')),
    config TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','queued','running','completed','failed','cancelled','interrupted','unsupported')),
    generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0),
    expected INTEGER CHECK(expected>=0),
    checkpoint INTEGER NOT NULL DEFAULT 0 CHECK(checkpoint>=0),
    error TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(document_id,stage,config)
);
CREATE TABLE document_processing_units (
    document_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    config TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal>=0),
    locator_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('completed','failed','unsupported')),
    digest TEXT NOT NULL,
    PRIMARY KEY(document_id,stage,config,ordinal),
    FOREIGN KEY(document_id,stage,config)
        REFERENCES document_processing_stages(document_id,stage,config) ON DELETE CASCADE
);
UPDATE storage_metadata SET value='9' WHERE key='schema_version';
PRAGMA user_version=9;
