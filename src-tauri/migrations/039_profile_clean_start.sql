ALTER TABLE profiles ADD COLUMN clean_start INTEGER NOT NULL DEFAULT 0 CHECK (clean_start IN (0, 1));
