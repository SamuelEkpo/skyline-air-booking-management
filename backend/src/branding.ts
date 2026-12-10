// Airline identification for travel documents (e-ticket spec,
// Samuel 2026-12-10 §1). Every value is env-configurable so a buyer
// rebrands without code changes; defaults follow Samuel's spec
// (Skyline Airways / "Fly Higher. Go Further."). NOTE: the existing
// web brand is "Skyline Air" — set AIRLINE_NAME to align documents
// with whichever name Samuel confirms. Support contacts have NO
// invented defaults: the reference design's phone/email may be
// placeholders, so they print only when configured
// (AIRLINE_SUPPORT_EMAIL / AIRLINE_SUPPORT_PHONE).
export interface AirlineBranding {
  name: string;
  slogan: string;
  website: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
}

export function airlineBranding(): AirlineBranding {
  return {
    name: process.env.AIRLINE_NAME?.trim() || "Skyline Airways",
    slogan: process.env.AIRLINE_SLOGAN?.trim() || "Fly Higher. Go Further.",
    website:
      process.env.AIRLINE_WEBSITE?.trim() ||
      process.env.FRONTEND_URL?.trim() ||
      null,
    supportEmail: process.env.AIRLINE_SUPPORT_EMAIL?.trim() || null,
    supportPhone: process.env.AIRLINE_SUPPORT_PHONE?.trim() || null,
  };
}
