ALTER TABLE payment_line_settings ADD COLUMN per_payment_enabled boolean NOT NULL DEFAULT true;
CREATE TABLE payment_line_command_replies (
 event_id text PRIMARY KEY REFERENCES payment_line_webhook_events(event_id),
 company_id text NOT NULL REFERENCES companies(id),mode text NOT NULL,environment text NOT NULL,
 command text NOT NULL,report_date date NOT NULL,page_offset integer NOT NULL,
 state text NOT NULL CHECK(state IN ('sending','accepted','denied','failed','uncertain')),
 response_status integer,request_id text,created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz
);
-- Also covers notifications produced by an older automatic-payment worker during a rolling release.
CREATE FUNCTION ck_guard_per_payment_notifications() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.state IN ('queued','processing','sending','retry') AND EXISTS (
  SELECT 1 FROM payment_line_settings s WHERE s.company_id=NEW.company_id AND s.mode=NEW.mode
   AND s.environment=NEW.environment AND NOT s.per_payment_enabled
 ) THEN
  NEW.state='disabled';NEW.last_error_code='per_payment_notifications_disabled';
  NEW.lease_until=NULL;NEW.lease_token=NULL;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER ck_per_payment_notifications_guard BEFORE INSERT OR UPDATE OF state ON payment_outbox
 FOR EACH ROW EXECUTE FUNCTION ck_guard_per_payment_notifications();
