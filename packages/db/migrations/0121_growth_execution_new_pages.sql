-- A connected change can add one new page (CREATE_PAGE): an HTML, Markdown or
-- MDX file where none exists yet, such as a campaign landing page. The stored
-- base is the empty source; the worker writes only while the path is still
-- free, so a new page never overwrites a file.
ALTER TABLE growth_execution_operations DROP CONSTRAINT IF EXISTS growth_execution_operations_action_kind_check;
ALTER TABLE growth_execution_operations ADD CONSTRAINT growth_execution_operations_action_kind_check
  CHECK (action_kind IN ('REMOVE_NOINDEX_META','SET_TITLE','SET_META_DESCRIPTION','SET_CANONICAL','ADD_JSON_LD','SET_IMAGE_ALT','REPLACE_MARKDOWN','CREATE_PAGE'));
ALTER TABLE growth_execution_operations DROP CONSTRAINT IF EXISTS growth_execution_kind_path_check;
ALTER TABLE growth_execution_operations ADD CONSTRAINT growth_execution_kind_path_check
  CHECK ((action_kind='CREATE_PAGE' AND file_path ~* '\.(html?|mdx?)$')
    OR (action_kind='REPLACE_MARKDOWN' AND file_path ~* '\.mdx?$')
    OR (action_kind NOT IN ('CREATE_PAGE','REPLACE_MARKDOWN') AND file_path ~* '\.html?$'));
-- The empty source is the only base a new page may have.
ALTER TABLE growth_execution_operations DROP CONSTRAINT IF EXISTS growth_execution_new_page_base_check;
ALTER TABLE growth_execution_operations ADD CONSTRAINT growth_execution_new_page_base_check
  CHECK (action_kind <> 'CREATE_PAGE' OR (base_blob_sha = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'
    AND before_sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'));
