-- Projects still gathering requirements were created with an empty firmware
-- selection, which the form showed as "Not Required". Every board now starts
-- selected; the customer removes the ones that do not need firmware.
--
-- Already-submitted projects are left alone: an empty selection there was
-- accepted at submit time. Idempotent: a second run matches no rows.
UPDATE "boxbuild_projects"
SET "firmware_board_indexes" = ARRAY(SELECT generate_series(1, "boards_count"))
WHERE "phase" = 'PROJECT_CREATED'
  AND cardinality("firmware_board_indexes") = 0;
