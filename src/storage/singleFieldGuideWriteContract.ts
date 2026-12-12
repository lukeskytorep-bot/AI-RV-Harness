// Fixed internal operation markers; never execute these as arbitrary SQL.
// Using the existing write coordinator preserves the workflow/research fences.
export const SINGLE_FIELD_GUIDE_WRITE = {
  append: "SELECT $1 /* field-guide-single-append-02 */",
  capacity: "SELECT $1,$2,$3 /* field-guide-single-capacity-02 */",
  ensure: "SELECT $1,$2 /* field-guide-single-ensure-02 */",
} as const;
