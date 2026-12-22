CREATE TABLE payment_slip_sync_jobs (
 payment_id uuid PRIMARY KEY REFERENCES payment_requests(id),attachment_id uuid NOT NULL REFERENCES payment_attachments(id),
 document_id uuid NOT NULL REFERENCES receiving_documents(id),company_id text NOT NULL REFERENCES companies(id),mode text NOT NULL,environment text NOT NULL,
 target_flow_id text,target_flow_number text,filename text NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','preparing','sending','retry','uploaded','blocked','failed','uncertain')),
 attempts integer NOT NULL DEFAULT 0,error_code text,next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,lease_until timestamptz,network_started_at timestamptz,upstream_attachment_id text,
 created_at timestamptz NOT NULL DEFAULT now(),uploaded_at timestamptz
);
CREATE INDEX payment_slip_sync_due ON payment_slip_sync_jobs(company_id,mode,environment,state,next_attempt_at);
CREATE FUNCTION ck_queue_confirmed_slip_to_flow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='paid' AND OLD.status IS DISTINCT FROM 'paid' AND NEW.source_document_id IS NOT NULL AND NEW.slip_attachment_id IS NOT NULL THEN
  INSERT INTO payment_slip_sync_jobs(payment_id,attachment_id,document_id,company_id,mode,environment,target_flow_id,target_flow_number,filename,state,error_code)
   SELECT NEW.id,a.id,d.id,NEW.company_id,NEW.mode,NEW.environment,d.flow_id,d.flow_number,
    'CK-'||NEW.payment_no||'-slip-'||replace(a.id::text,'-','')||CASE a.mime WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' ELSE '.pdf' END,
    CASE WHEN d.status='synced' AND COALESCE(d.flow_document_status,'active')='active' AND d.flow_id ~ '^[1-9][0-9]*$' AND NULLIF(d.flow_number,'') IS NOT NULL THEN 'queued' ELSE 'blocked' END,
    CASE WHEN d.status='synced' AND COALESCE(d.flow_document_status,'active')='active' AND d.flow_id ~ '^[1-9][0-9]*$' AND NULLIF(d.flow_number,'') IS NOT NULL THEN NULL ELSE 'flow_document_unavailable' END
   FROM receiving_documents d JOIN payment_attachments a ON a.id=NEW.slip_attachment_id AND a.payment_id=NEW.id AND a.company_id=NEW.company_id AND a.type='slip'
   WHERE d.id=NEW.source_document_id AND d.company_id=NEW.company_id AND d.mode=NEW.mode
    AND COALESCE(d.body->>'catalogEnvironment',CASE WHEN d.mode='mock' THEN 'mock' ELSE 'sandbox' END)=NEW.environment
   ON CONFLICT(payment_id) DO NOTHING;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER ck_confirmed_slip_to_flow AFTER UPDATE OF status ON payment_requests FOR EACH ROW EXECUTE FUNCTION ck_queue_confirmed_slip_to_flow();
