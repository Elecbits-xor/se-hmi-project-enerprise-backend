-- Custom SQL migration file, put your code below! --
-- The UOM list becomes platform-wide (0107), and starts from the agreed base set.
--
-- Every existing row goes first: they were per-org test units (one org, eight rows) that nothing
-- references, and keeping them would put units nobody chose on every organization's list.
-- Codes are what `uomCodeOf` derives from each name. Hour is seeded disabled: nothing is quoted
-- or received in hours yet, and it can be switched on from the platform.
DELETE FROM "uoms";--> statement-breakpoint
INSERT INTO "uoms" ("code", "name", "symbol", "category", "status", "description") VALUES
  ('uom-nos',      'Nos',      'nos', 'quantity',  'active',   'Numbers — a count of whole items.'),
  ('uom-piece',    'Piece',    'pc',  'quantity',  'active',   'A count of individual pieces.'),
  ('uom-pair',     'Pair',     'pr',  'quantity',  'active',   'A count of matched pairs.'),
  ('uom-set',      'Set',      'set', 'set',       'active',   'A bundle sold together as one.'),
  ('uom-reel',     'Reel',     'rl',  'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-tray',     'Tray',     'tr',  'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-tube',     'Tube',     'tb',  'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-box',      'Box',      'box', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-carton',   'Carton',   'ctn', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-panel',    'Panel',    'pnl', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-pallet',   'Pallet',   'plt', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-roll',     'Roll',     'rol', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-jar',      'Jar',      'jar', 'packaging', 'active',   'Packaging — how goods ship, not what a quantity counts.'),
  ('uom-kilogram', 'Kilogram', 'kg',  'weight',    'active',   NULL),
  ('uom-gram',     'Gram',     'g',   'weight',    'active',   NULL),
  ('uom-meter',    'Meter',    'm',   'length',    'active',   NULL),
  ('uom-litre',    'Litre',    'L',   'volume',    'active',   NULL),
  ('uom-hour',     'Hour',     'hr',  'service',   'disabled', NULL);
