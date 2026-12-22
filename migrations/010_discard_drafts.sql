ALTER TABLE receiving_documents DROP CONSTRAINT receiving_documents_status_check;
ALTER TABLE receiving_documents ADD CONSTRAINT receiving_documents_status_check CHECK(status IN ('draft','pending_review','approved','submitting','synced','failed','unknown','discarded'));
