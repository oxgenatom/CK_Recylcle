CREATE TABLE payment_creation_jobs (
 document_id uuid PRIMARY KEY REFERENCES receiving_documents(id),
 company_id text NOT NULL REFERENCES companies(id),mode text NOT NULL CHECK(mode IN ('mock','live')),environment text NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','blocked')),
 payment_id uuid REFERENCES payment_requests(id),attempts integer NOT NULL DEFAULT 0,
 error_code text,next_attempt_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz
);
CREATE INDEX payment_creation_jobs_due ON payment_creation_jobs(company_id,mode,environment,state,next_attempt_at);
-- Only new transitions to confirmed success enter the queue. Installing this never backfills old bills.
CREATE FUNCTION ck_queue_payment_after_flow_success() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='synced' AND OLD.status IS DISTINCT FROM 'synced'
    AND NULLIF(NEW.flow_id,'') IS NOT NULL AND NULLIF(NEW.flow_number,'') IS NOT NULL
    AND COALESCE(NEW.flow_document_status,'active')='active' THEN
  INSERT INTO payment_creation_jobs(document_id,company_id,mode,environment)
   VALUES(NEW.id,NEW.company_id,NEW.mode,COALESCE(NEW.body->>'catalogEnvironment',CASE WHEN NEW.mode='mock' THEN 'mock' ELSE 'sandbox' END))
   ON CONFLICT(document_id) DO NOTHING;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER ck_payment_after_flow_success AFTER UPDATE OF status ON receiving_documents
 FOR EACH ROW EXECUTE FUNCTION ck_queue_payment_after_flow_success();
