-- The starting document kinds, and every existing file labelled from them.
--
-- A data migration rather than a seed script because the next migration drops
-- `documents.kind`, and the backfill below is the only reader of it: it has to
-- run after the table exists and before the column goes, in the same
-- `db:migrate`. Idempotent: the kinds insert on conflict-nothing, and the
-- updates only touch rows with no snapshot yet.
INSERT INTO "global_document_kinds" ("code", "name", "description") VALUES
  ('bom', 'BOM', 'Bills of materials.'),
  ('gerber', 'Gerber', 'PCB fabrication outputs.'),
  ('pnp', 'Pick & place', 'Centroid / placement files.'),
  ('drawing', 'Drawing', 'Assembly, mechanical and fabrication drawings.'),
  ('cad', 'CAD', '3D models, STEP files and stack-ups.'),
  ('datasheet', 'Datasheet', 'Component datasheets and equipment lists.'),
  ('test_report', 'Test report', 'Inspection, test and sample reports.'),
  ('kyc', 'KYC', 'GST, PAN, incorporation and address proof.'),
  ('licence', 'Licence', 'Trade, factory, MSME and freight licences.'),
  ('banking', 'Banking', 'Cancelled cheques, passbooks and bank letters.'),
  ('financial', 'Financial', 'Financial statements, balance sheets and returns.'),
  ('certification', 'Certification', 'ISO, IATF, AS9100, NABL, calibration and quality certificates.'),
  ('compliance', 'Compliance', 'RoHS / REACH, CE / FCC / UL, insurance, NDA and safety documents.'),
  ('commercial', 'Commercial', 'Purchase orders, invoices, delivery challans and quotations.'),
  ('other', 'Other', 'Anything that fits none of the above.')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint

-- The typed uploads, by the tree their key sits in: the prefix is written by the
-- pipeline, so it is the one label no client chose.
UPDATE "documents" AS d
SET "kind_snapshot" = jsonb_build_object('id', k."id", 'code', k."code", 'name', k."name")
FROM (VALUES ('bom-files/', 'bom'), ('gerber-files/', 'gerber'), ('pnp-files/', 'pnp'))
  AS m("prefix", "code")
JOIN "global_document_kinds" AS k ON k."code" = m."code"
WHERE d."kind_snapshot" IS NULL
  AND starts_with(d."filekey", m."prefix");
--> statement-breakpoint

-- General documents, from the free-text label they were stored with: the customer
-- upload form's values, the vendor onboarding form's field ids, and the internal
-- labels written so far.
UPDATE "documents" AS d
SET "kind_snapshot" = jsonb_build_object('id', k."id", 'code', k."code", 'name', k."name")
FROM (VALUES
  ('assembly_drawing', 'drawing'),
  ('stackUpProfileDetails', 'cad'),
  ('equipmentList', 'datasheet'),
  ('sampleTestReportLinkUpload', 'test_report'),
  ('iqc_lot_photo', 'test_report'),
  ('gstDetailsForm', 'kyc'),
  ('gstOrVatRegistrationCertificate', 'kyc'),
  ('gst_certificate', 'kyc'),
  ('panCardAttachment', 'kyc'),
  ('pan_card', 'kyc'),
  ('companyPanTaxRegistrationCopy', 'kyc'),
  ('companyIncorporationCertificate', 'kyc'),
  ('incorporation_certificate', 'kyc'),
  ('addressProofAttachment', 'kyc'),
  ('tradeLicense', 'licence'),
  ('factoryLicence', 'licence'),
  ('msmeCertificate', 'licence'),
  ('transportFreightLicenseAttachment', 'licence'),
  ('cancelledCheque', 'banking'),
  ('chequeBankPassbook', 'banking'),
  ('bankVerificationLetter', 'banking'),
  ('financialStatementsLast3YearsForPrivateLimitedOnly', 'financial'),
  ('iso9001Document', 'certification'),
  ('iso14001Document', 'certification'),
  ('iso45001Document', 'certification'),
  ('iso13485Document', 'certification'),
  ('iatf16949Document', 'certification'),
  ('as9100Document', 'certification'),
  ('nablAccreditedDocument', 'certification'),
  ('isoIec17025Document', 'certification'),
  ('accreditationCertificate', 'certification'),
  ('calibrationCertificates', 'certification'),
  ('qualityCertificates', 'certification'),
  ('qualityCertificateComplianceDocs', 'certification'),
  ('certificationDocuments', 'certification'),
  ('ipcMembershipCertificationDocument', 'certification'),
  ('rohsReachDeclaration', 'compliance'),
  ('ceFccIecComplianceDocument', 'compliance'),
  ('ulComplianceDocument', 'compliance'),
  ('insuranceCertificate', 'compliance'),
  ('ndaAttachment', 'compliance'),
  ('safetyDocuments', 'compliance'),
  ('purchase_order', 'commercial'),
  ('invoice', 'commercial'),
  ('inward_invoice', 'commercial'),
  ('inward_delivery_challan', 'commercial')
) AS m("label", "code")
JOIN "global_document_kinds" AS k ON k."code" = m."code"
WHERE d."kind_snapshot" IS NULL
  AND starts_with(d."filekey", 'documents/')
  AND d."kind" = m."label";
--> statement-breakpoint

-- Every other general document — unlabelled ('document'), 'other', the onboarding
-- form's catch-all fields and test rows — is Other. Files of the other
-- upload types (box build attachments, chat attachments, inward photos, production
-- media) keep no kind: they are not filed by a person.
UPDATE "documents" AS d
SET "kind_snapshot" = jsonb_build_object('id', k."id", 'code', k."code", 'name', k."name")
FROM "global_document_kinds" AS k
WHERE k."code" = 'other'
  AND d."kind_snapshot" IS NULL
  AND starts_with(d."filekey", 'documents/');
