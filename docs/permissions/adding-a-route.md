# Permissions: adding a new route

What to do, in order, when you add a route to the backend, so that it is gated correctly and
members can be given access to it.

There are no permission scripts any more, so every step below is done by hand.

---

## 1. Decide what gate the route needs

| The route is… | Gate | Steps to follow |
|---|---|---|
| Something a member does inside an org (most routes) | `checkPermission(PERMISSIONS.X.Y)` | All of them |
| Managing members, invitations, access or role templates | `requireOwner` | 2 and 6 only |
| Not tied to an org: auth, `/me`, MFA, reference lists (units, packaging, MSL levels), webhooks | No gate | 2 and 6 only |

---

## 2. Build the route

Normal feature work, following `CLAUDE.md`:

- route, controller, service, repository and Zod schemas in `src/features/<feature>/`;
- register the endpoint in the feature's `<feature>.docs.ts`, so it appears in Swagger.

---

## 3. Add the permission to the seed

File: `src/features/permissions/seed/permission-seed.json`.

Do this **once for each face** (customer, vendor) the route is mounted on. Example for
`iqc-task:approve` on the customer face:

```jsonc
// permissions
{
  "id": "perm_customer_iqc_task_approve",
  "key": "iqc-task:approve",
  "resource": "iqc-task",
  "action": "approve",
  "portalType": "customer",
  "description": "Approve IQC tasks."
}

// permissionGroupPermissions: its feature group, plus Standard Access if members should keep it
{ "groupId": "grp_customer_iqc_task",        "permissionId": "perm_customer_iqc_task_approve" }
{ "groupId": "grp_customer_standard_access", "permissionId": "perm_customer_iqc_task_approve" }

// permissionDependencies: any action other than view depends on the resource's view
{
  "permissionId": "perm_customer_iqc_task_approve",
  "dependsOnPermissionId": "perm_customer_iqc_task_view"
}
```

Rules:

- **Id:** `perm_<face>_<resource>_<action>`, with dashes turned into underscores.
- **Key:** `resource:action`, both lower-kebab, and exactly the `resource` and `action` fields
  joined by `:`.
- **Group:** put it in the feature's existing group. A brand-new feature needs a group in
  `permissionGroups` (id `grp_<face>_<area>`, key `<face>-<area>`, `orgId: null`), nested under a
  top-level group through `permissionGroupChildren`.
- **Standard Access:** link it if every member should be able to do this by default. Leave it
  out for sensitive actions that owners should grant deliberately (creating POs, sending RFQs,
  stock adjustments).
- **Dependency:** every non-`view` action depends on the same resource's `view`. Both sides must
  be on the same face.
- **Every permission must be in at least one group.**

`seed/permission-seed.ts` checks the file whenever it is imported: duplicate ids or keys,
missing ids, links across faces, loops, and permissions in no group all fail with a list of every
problem. Nothing in the app imports it at the moment, so run the check yourself (step 6).

---

## 4. Add the key to the backend constants

File: `src/shared/constants/permissions.ts`.

```ts
IQC_TASK: {
  APPROVE: 'iqc-task:approve',
  // …
},
```

Route files name keys through this object, so a typo is a compile error. Nothing checks it
against the seed, so compare the two by eye.

The frontend has no copy of the keys, so there is nothing to add there.

---

## 5. Gate the route

Put `checkPermission` before validation and the controller:

```ts
iqcRoutes.post(
  '/tasks/:id/approve',
  checkPermission(PERMISSIONS.IQC_TASK.APPROVE),
  validateBody(approveTaskSchema),
  iqcController.approveTask,
);
```

- `authenticate` and `loadMembership` must run before it. The org routers usually attach both at
  router level.
- **Exactly one** `checkPermission` per route.
- For an owner-only route, use `requireOwner` instead (usually on the whole router) and skip
  steps 3 and 4.

---

## 6. Check your work

- `npm run typecheck`: a wrong `PERMISSIONS.X.Y` fails here.
- `npm run format` on the files you touched only.
- The endpoint appears in `/docs`.
- Check the seed file:
  ```bash
  npx tsx -e "import('./src/features/permissions/seed/permission-seed.ts').then(m => console.log('seed ok', m.permissionSeed.permissions.length))"
  ```
  It prints `seed ok <count>`, or throws listing every problem.

---

## 7. Load the new rows into every database, before or with the deploy

There is **no script** for this at the moment; the old `db:seed-permissions` was removed. Until
a replacement exists, the new rows from step 3 have to be inserted into each environment's
database another way. The insert SQL the old script used is in
[removed-scripts.md, 3.3](removed-scripts.md#33-what-it-did-in-order).

Insert in this order: the permission row, then a new group (if any), then the group links, then
the dependency.

If you skip this step, the route returns **403 to everyone except owners**, because nobody can
hold a key that isn't in the database.

---

## 8. Nothing to change in the frontend

- The new permission shows up in the access editor by itself, because the editor reads the
  catalogue from `GET /permissions/hierarchy`.
- Members who hold Standard Access (or the group you put it in) get it on their next request.
  Nobody's stored access needs editing.
- The UI doesn't hide pages or buttons by permission; a refused request shows "Permission not
  granted" or a toast.

---

## Checklist

- [ ] Picked the gate: `checkPermission`, `requireOwner`, or none
- [ ] Route built and registered in `<feature>.docs.ts`
- [ ] Permission added to `permission-seed.json` for each face: row, group link, Standard Access
      (if wanted), dependency on `:view`
- [ ] Key added to `src/shared/constants/permissions.ts`
- [ ] `checkPermission(PERMISSIONS.X.Y)` on the route
- [ ] Typecheck passes, seed check passes, touched files formatted, `/docs` shows it
- [ ] New rows loaded into every environment's database before or with the deploy
