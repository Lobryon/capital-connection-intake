// /pages/api/lender-data.js
//
// Server-side only. This route holds the Airtable token (read from the
// environment, never from client code) and proxies a read-only fetch of
// the "Lender Programs" table, reshaped into the exact same flat object
// shape the front-end's runMatch() already expects (the same shape as
// CapitalConnection_LenderData_Snapshot.json).
//
// The browser NEVER sees the Airtable token. It only ever talks to
// /api/lender-data, which is this file running on Vercel's servers.

const BASE_ID = "appEnJWQBHw77wpsw"; // Capital Connection — Lenders
const PROGRAMS_TABLE = "Lender Programs"; // tblVjxlzswsDnG5BG
const LENDERS_TABLE = "Lenders"; // tblDm7wZntFdFrlVK

// Airtable field names (as they appear in the base) mapped to the flat
// keys the matching engine expects. These MUST match the live base
// exactly — verified directly against the base schema on 2026-07-03
// after discovering the previous map was badly out of sync (field names
// had been renamed in Airtable — e.g. "Program" -> "Program Type" —
// without this map being updated, which silently broke most gates).
//
// reliability and excludedStates live on the LENDERS table, not
// Lender Programs, so they're resolved via the lender-id lookup below
// rather than through this map.
const FIELD_MAP = {
  lender: "Lender", // linked-record field, resolved via lookup below
  program: "Program Type",
  land: "Land / Lot",
  unit14: "1-4 Unit",
  multifamily: "Multifamily (5+)",
  mixedUse: "Mixed-Use",
  commercial: "Commercial",
  minCredit: "Min Credit Score",
  minExp: "Min Experience (# deals, 3yr)",
  maxLTARV: "Max LTARV %",
  maxLTC: "Max LTC %",
  cashOutCap: "Cash-Out Cap %",
  cashOutRefi: "Cash-Out Refi?",
  ruralEligible: "Rural Eligible?",
  ruralMaxLTV: "Rural Max LTV %",
  avgDaysToClose: "Avg Days to Close",
  tenYearLookback: "10-Year Lookback?",
  confidence: "Confidence",
  contact: "Primary Contact",
  contactEmail: "Contact Email",
  contactPhone: "Contact Phone",
  notes: "Program Notes",
};

// Lenders-table field names (per-lender info, not per-program).
const LENDER_FIELD_MAP = {
  name: "Lender Name",
  reliability: "Reliability (1-5)",
  excludedStates: "Excluded States",
};

async function fetchAllRecords(tableName, token) {
  const records = [];
  let offset;
  do {
    const url = new URL(
      `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(tableName)}`
    );
    url.searchParams.set("pageSize", "100");
    if (offset) url.searchParams.set("offset", offset);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Airtable fetch failed (${res.status}): ${body}`);
    }

    const data = await res.json();
    records.push(...data.records);
    offset = data.offset;
  } while (offset);

  return records;
}

function val(fields, key) {
  const v = fields[FIELD_MAP[key]];
  return v === undefined ? null : v;
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = process.env.AIRTABLE_TOKEN;
  if (!token) {
    return res.status(500).json({
      error:
        "Server misconfigured: AIRTABLE_TOKEN is not set in the environment.",
    });
  }

  try {
    const [programRecords, lenderRecords] = await Promise.all([
      fetchAllRecords(PROGRAMS_TABLE, token),
      fetchAllRecords(LENDERS_TABLE, token),
    ]);

    // Build a lookup from Lenders record ID -> lender-level info, since
    // the "Lender" field on Lender Programs is a linked record (array of
    // record IDs), not a plain string, and reliability/excludedStates
    // live on the Lenders table, not on the program row itself.
    const lenderById = {};
    for (const rec of lenderRecords) {
      const lf = rec.fields;
      lenderById[rec.id] = {
        name: lf[LENDER_FIELD_MAP.name] ?? "",
        reliability: lf[LENDER_FIELD_MAP.reliability] ?? null,
        excludedStates: lf[LENDER_FIELD_MAP.excludedStates] ?? null,
      };
    }

    const LENDER_DATA = programRecords.map((rec) => {
      const f = rec.fields;
      const linkedLenderIds = f[FIELD_MAP.lender];
      const linkedLenderId = Array.isArray(linkedLenderIds)
        ? linkedLenderIds[0]
        : null;
      const lenderInfo = linkedLenderId ? lenderById[linkedLenderId] : null;

      return {
        lender: lenderInfo?.name ?? "",
        reliability: lenderInfo?.reliability ?? null,
        excludedStates: lenderInfo?.excludedStates ?? null,
        program: val(f, "program"),
        land: !!val(f, "land"),
        unit14: !!val(f, "unit14"),
        multifamily: !!val(f, "multifamily"),
        mixedUse: !!val(f, "mixedUse"),
        commercial: !!val(f, "commercial"),
        minCredit: val(f, "minCredit"),
        minExp: val(f, "minExp"),
        maxLTARV: val(f, "maxLTARV"),
        maxLTC: val(f, "maxLTC"),
        cashOutCap: val(f, "cashOutCap"),
        cashOutRefi: val(f, "cashOutRefi"),
        ruralEligible: val(f, "ruralEligible"),
        ruralMaxLTV: val(f, "ruralMaxLTV"),
        avgDaysToClose: val(f, "avgDaysToClose"),
        tenYearLookback: !!val(f, "tenYearLookback"),
        confidence: val(f, "confidence"),
        contact: val(f, "contact") ?? "",
        contactEmail: val(f, "contactEmail") ?? "",
        contactPhone: val(f, "contactPhone") ?? "",
        notes: val(f, "notes") ?? "",
      };
    });

    // Cache at the edge for 5 minutes so repeated form loads don't all
    // hammer Airtable; Lane's edits still show up within minutes.
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=60");
    return res.status(200).json(LENDER_DATA);
  } catch (err) {
    console.error("lender-data API error:", err);
    return res.status(502).json({ error: "Failed to load lender data." });
  }
}
