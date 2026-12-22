CREATE TABLE receipt_reference_counters (
 company_id text NOT NULL REFERENCES companies(id),
 mode text NOT NULL,
 environment text NOT NULL,
 receipt_date date NOT NULL,
 last_number integer NOT NULL CHECK(last_number BETWEEN 1 AND 99999),
 PRIMARY KEY(company_id,mode,environment,receipt_date)
);

-- Continue existing sequential references. Retain legacy references for submitted documents.
INSERT INTO receipt_reference_counters(company_id,mode,environment,receipt_date,last_number)
SELECT company_id,mode,
 COALESCE(body->>'catalogEnvironment',CASE WHEN mode='mock' THEN 'mock' ELSE 'sandbox' END),
 to_date(substring(body->>'reference' from 4 for 8),'YYYYMMDD'),
 max(right(body->>'reference',5)::integer)
FROM receiving_documents
WHERE body->>'reference' ~ '^CK-[0-9]{8}-[0-9]{5}$'
GROUP BY 1,2,3,4;
