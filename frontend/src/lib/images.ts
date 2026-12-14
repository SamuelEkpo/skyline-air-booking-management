// Photographic showcase imagery embedded in SVG wrappers (text — pushable via the GitHub
// snapshot flow, unlike binary photos). One consistent style:
// photorealistic generated imagery, compressed JPEG inside SVG.
// Showcase imagery, not operational photographs of specific aircraft.
export function destinationImage(code: string, city: string): { src: string; alt: string } {
  return {
    src: `/images/dest-${code.toLowerCase()}.svg`,
    alt: `Photograph-style golden-hour view of ${city} (${code}) `,
  };
}

export const HERO_IMAGE = {
  src: "/images/hero-aircraft.svg",
  alt: "Skyline Air jet above golden clouds beside a glowing particle globe of Africa and Europe with golden orbit routes",
};

export const CABIN_IMAGES: Record<string, { src: string; alt: string }> = {
  ECONOMY: { src: "/images/cabin-economy.svg", alt: "Economy cabin seats" },
  PREMIUM_ECONOMY: {
    src: "/images/cabin-premium.svg",
    alt: "Premium Economy cabin seats",
  },
  BUSINESS: { src: "/images/cabin-business.svg", alt: "Business cabin seats" },
  FIRST: { src: "/images/cabin-first.svg", alt: "First cabin seats" },
};

export const EXPERIENCE_IMAGES = {
  checkin: { src: "/images/experience-checkin.svg", alt: "an airport check-in desk" },
  baggage: { src: "/images/experience-baggage.svg", alt: "suitcases on a baggage belt" },
  boarding: { src: "/images/experience-boarding.svg", alt: "a boarding pass at the gate" },
};
