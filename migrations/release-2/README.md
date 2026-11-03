# Release 2 — the two DROP migrations

Held back from `migrations/` ON PURPOSE. They are not in `meta/_journal.json`, so `db:migrate`
cannot see them and cannot apply them by accident; keeping them out of the numbered folder also
stops `db:generate` colliding with the numbers they are named for.

**Why they are not in release 1** (docs/46, "SETTLED: one PR — but not one release"). During a
rolling deploy the OLD pods are still running and still read `shipments.packages`,
`shipment_documents.delivery_challan_id` and `delivery_challans`. Dropping any of them in the same
release as the code that stops reading them takes down every old pod still serving traffic.

| Release | Carries |
|---|---|
| 1 | 0201, 0202, 0203 + the backfills + every code change. Additive only |
| 2 | these two, once release 1 is fully rolled out |

## How to land them

The SQL below is exactly what `drizzle-kit generate` emitted against the release-1 snapshot, so it
has not been hand-edited and does not need to be. To ship them:

1. Delete `packages` from `shipments`, and `deliveryChallanId` + the whole `deliveryChallans`
   table, from `src/db/schema/shipments.ts`.
2. `npm run db:status`, then `npm run db:generate -- --name drop-shipments-packages` and again
   with `--name drop-delivery-challans`. The output should match these two files; if it does not,
   the schema moved since and the GENERATED version is the one to keep.
3. Review, apply against the local `:5433` database first, verify the columns are actually gone,
   then `npm run db:status` again.

## Known wrinkle in B2

drizzle emits `DROP TABLE "delivery_challans" CASCADE` BEFORE dropping
`shipment_documents.delivery_challan_id`, which is the reverse of the order docs/46 specifies and
relies on CASCADE to take the FK with it. Left exactly as generated rather than hand-reordered
(CLAUDE.md §4), but worth a second look at review time: a `CASCADE` drop takes every dependent
object, not only the one you had in mind. Check `pg_depend` for anything else hanging off that
table before running it.
