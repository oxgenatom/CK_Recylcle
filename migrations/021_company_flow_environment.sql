-- NULL keeps the deployment default until a company admin explicitly saves a selection.
ALTER TABLE companies ADD COLUMN flow_environment text
  CHECK (flow_environment IN ('sandbox','production'));
