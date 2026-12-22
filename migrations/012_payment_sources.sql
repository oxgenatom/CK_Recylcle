ALTER TABLE payment_requests ADD COLUMN source_document_id uuid REFERENCES receiving_documents(id);
ALTER TABLE payment_requests ADD COLUMN source_document_version integer;
ALTER TABLE payment_requests ADD COLUMN source_snapshot jsonb;
ALTER TABLE payment_requests ADD CONSTRAINT payment_source_complete CHECK (
 (source_document_id IS NULL AND source_document_version IS NULL AND source_snapshot IS NULL)
 OR (source_document_id IS NOT NULL AND source_document_version IS NOT NULL AND source_document_version>0 AND source_snapshot IS NOT NULL)
);
CREATE UNIQUE INDEX payment_one_active_source ON payment_requests(company_id,mode,environment,source_document_id)
 WHERE source_document_id IS NOT NULL AND status<>'cancelled';
