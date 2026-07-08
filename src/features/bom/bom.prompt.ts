export const HEADER_DETECTION_PROMPT = `You are given the header row of a Bill of Materials (BOM) table as a JSON index map of { header name: original index }. Some entries are real table columns; others may be blank, or junk/irrelevant text before or after the real columns.

Identify only the real BOM table columns and return a JSON map of { header name: original index }.

Rules:
- Keep the original index for each real column exactly as given. Do NOT renumber. If real columns have blank cells between them, keep the gaps (e.g. a column at index 5 stays 5).
- Exclude blank keys (empty header names) — do not include them in the output.
- Exclude junk/irrelevant keys that appear before or after the real table columns.
- There is exactly one BOM table. Keep only its contiguous block of real column headers.
- Return ONLY the JSON object, no prose, no markdown.

Examples:
Input: {"column1":0,"column2":1,"column3":2}
-> {"column1":0,"column2":1,"column3":2}

Input: {"column1":0,"":1,"column2":2,"":3,"":4,"column3":5}
-> {"column1":0,"column2":2,"column3":5}

Input: {"column1":0,"column2":1,"column3":2,"this":3,"i":4,"s":5,"b":6,"o":7,"m":8}
-> {"column1":0,"column2":1,"column3":2}`;
