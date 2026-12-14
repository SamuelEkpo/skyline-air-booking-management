// Branded illustration assets (SVG, text — pushable via the GitHub
// snapshot flow, unlike binary photos). One consistent style:
// deep navy / sky / cyan, golden-hour gradients, line-art skylines.
// These are showcase illustrations, not operational photographs.
export function destinationImage(code: string, city: string): { src: string; alt: string } {
  return {
    src: `/images/dest-${code.toLowerCase()}.svg`,
    alt: `Illustrated golden-hour skyline of ${city} (${code}) with a Skyline Air jet`,
  };
}

export const HERO_IMAGE = {
  src: "/images/hero-aircraft.svg",
  alt: "Illustrated Skyline Air jet climbing over an airport terminal at golden hour",
};

export const CABIN_IMAGES: Record<string, { src: string; alt: string }> = {
  ECONOMY: { src: "/images/cabin-economy.svg", alt: "Illustration of Economy cabin seats" },
  PREMIUM_ECONOMY: {
    src: "/images/cabin-premium.svg",
    alt: "Illustration of Premium Economy cabin seats",
  },
  BUSINESS: { src: "/images/cabin-business.svg", alt: "Illustration of Business cabin seats" },
  FIRST: { src: "/images/cabin-first.svg", alt: "Illustration of First cabin seats" },
};

export const EXPERIENCE_IMAGES = {
  checkin: { src: "/images/experience-checkin.svg", alt: "Illustration of an airport check-in desk" },
  baggage: { src: "/images/experience-baggage.svg", alt: "Illustration of suitcases on a baggage belt" },
  boarding: { src: "/images/experience-boarding.svg", alt: "Illustration of a boarding pass at the gate" },
};
