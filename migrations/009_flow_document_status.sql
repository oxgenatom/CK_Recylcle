ALTER TABLE receiving_documents
 ADD COLUMN flow_document_status text CHECK (flow_document_status IN ('active','cancelled','deleted')),
 ADD COLUMN flow_status_name text,
 ADD COLUMN flow_checked_at timestamptz,
 ADD COLUMN flow_connection_key text;
