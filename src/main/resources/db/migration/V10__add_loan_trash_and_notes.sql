ALTER TABLE loans
    ADD COLUMN notes VARCHAR(2000),
    ADD COLUMN deleted_at TIMESTAMPTZ,
    ADD COLUMN version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0);
CREATE INDEX idx_active_loans_created ON loans(created_at) WHERE deleted_at IS NULL;
