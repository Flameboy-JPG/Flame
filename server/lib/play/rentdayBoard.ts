// A trip round the world: an original board, prices and deck, with no art, wording or layout
// taken from any other game. Forty squares clockwise from Start, ten to a side, with the
// corners as the four special squares.

export type SquareKind = "start" | "city" | "airport" | "company" | "lucky" | "tax" | "prison" | "goprison" | "vacation";

export type Square = {
  name: string;
  kind: SquareKind;
  /** A city's place in COUNTRIES. */
  country?: number;
  /** What it costs to buy. Mortgaging pays half of it. */
  price?: number;
  /** One building in this city. Selling pays half of it. */
  house?: number;
  /** Base, one to four houses, hotel. */
  rents?: number[];
  /** What a tax square takes. */
  fee?: number;
};

/** `flag` is the ISO 3166 alpha-2 code, lowercase. */
export const COUNTRIES = [
  { name: "Portugal", flag: "pt" },
  { name: "Mexico", flag: "mx" },
  { name: "Spain", flag: "es" },
  { name: "Canada", flag: "ca" },
  { name: "South Korea", flag: "kr" },
  { name: "Australia", flag: "au" },
  { name: "Japan", flag: "jp" },
  { name: "USA", flag: "us" },
] as const;

const city = (name: string, country: number, price: number, house: number, rents: number[]): Square => ({
  name,
  kind: "city",
  country,
  price,
  house,
  rents,
});
const airport = (name: string): Square => ({ name, kind: "airport", price: 200 });
const company = (name: string): Square => ({ name, kind: "company", price: 150 });
const lucky: Square = { name: "Lucky Break", kind: "lucky" };

export const BOARD: readonly Square[] = [
  { name: "Start", kind: "start" },
  city("Porto", 0, 60, 40, [4, 20, 60, 180, 320, 450]),
  lucky,
  city("Lisbon", 0, 70, 40, [6, 30, 90, 230, 360, 480]),
  { name: "Road Tax", kind: "tax", fee: 100 },
  airport("MAD Airport"),
  city("Monterrey", 1, 100, 50, [8, 40, 110, 300, 420, 560]),
  lucky,
  city("Puebla", 1, 100, 50, [8, 40, 110, 300, 420, 560]),
  city("Mexico City", 1, 120, 50, [10, 50, 130, 340, 460, 600]),

  { name: "Prison", kind: "prison" },
  city("Valencia", 2, 140, 90, [12, 60, 170, 450, 610, 760]),
  company("Power Company"),
  city("Seville", 2, 140, 90, [12, 60, 170, 450, 610, 760]),
  city("Madrid", 2, 160, 90, [14, 70, 200, 500, 680, 820]),
  airport("YYZ Airport"),
  city("Calgary", 3, 180, 100, [16, 80, 220, 550, 720, 900]),
  lucky,
  city("Montreal", 3, 180, 100, [16, 80, 220, 550, 720, 900]),
  city("Toronto", 3, 200, 100, [18, 90, 240, 600, 780, 960]),

  { name: "Vacation", kind: "vacation" },
  city("Busan", 4, 220, 140, [20, 100, 290, 700, 860, 1040]),
  lucky,
  city("Incheon", 4, 220, 140, [20, 100, 290, 700, 860, 1040]),
  city("Seoul", 4, 240, 140, [22, 110, 320, 750, 920, 1100]),
  airport("SYD Airport"),
  city("Perth", 5, 260, 150, [24, 120, 350, 820, 1000, 1180]),
  city("Melbourne", 5, 260, 150, [24, 120, 350, 820, 1000, 1180]),
  company("Water Company"),
  city("Sydney", 5, 280, 150, [26, 130, 380, 860, 1050, 1240]),

  { name: "Go to Prison", kind: "goprison" },
  city("Nagoya", 6, 300, 190, [28, 140, 420, 950, 1140, 1320]),
  city("Osaka", 6, 300, 190, [28, 140, 420, 950, 1140, 1320]),
  lucky,
  city("Tokyo", 6, 320, 190, [30, 160, 460, 1020, 1220, 1400]),
  airport("LAX Airport"),
  lucky,
  city("Chicago", 7, 360, 200, [40, 180, 520, 1120, 1350, 1560]),
  { name: "Hotel Tax", kind: "tax", fee: 75 },
  city("New York", 7, 400, 200, [50, 210, 600, 1300, 1600, 1900]),
];

export const PRISON = BOARD.findIndex((q) => q.kind === "prison");
export const AIRPORT_RENTS = [25, 50, 100, 200];
export const COMPANY_FACTORS = [5, 12];
export const OWNABLE = BOARD.flatMap((q, i) => (q.price ? [i] : []));
export const CITIES = BOARD.flatMap((q, i) => (q.kind === "city" ? [i] : []));
export const AIRPORTS = BOARD.flatMap((q, i) => (q.kind === "airport" ? [i] : []));
export const COMPANIES = BOARD.flatMap((q, i) => (q.kind === "company" ? [i] : []));
export const COUNTRY_CITIES = COUNTRIES.map((_, c) => CITIES.filter((i) => BOARD[i].country === c));

export type Card =
  | { text: string; kind: "money"; amount: number }
  | { text: string; kind: "goto"; square: number }
  | { text: string; kind: "airport" }
  | { text: string; kind: "back"; steps: number }
  | { text: string; kind: "prison" }
  | { text: string; kind: "each"; amount: number }
  | { text: string; kind: "pardon" };

export const CARDS: readonly Card[] = [
  { kind: "money", amount: 120, text: "Your travel blog lands a sponsor. Collect $120." },
  { kind: "money", amount: 60, text: "You sell a spare suitcase at a night market. Collect $60." },
  { kind: "money", amount: 150, text: "Your holiday photo wins a magazine contest. Collect $150." },
  { kind: "money", amount: -40, text: "Fined for jaywalking on the way to the metro. Pay $40." },
  { kind: "money", amount: -80, text: "Your bag is over the weight limit at check-in. Pay $80." },
  { kind: "money", amount: -120, text: "You left the hotel tap running and flooded the room below. Pay $120." },
  { kind: "money", amount: -25, text: "A parking ticket follows you home from abroad. Pay $25." },
  { kind: "goto", square: 0, text: "A free shuttle runs straight back to Start. Ride there and get paid." },
  { kind: "goto", square: 39, text: "An old friend has a spare sofa in New York. Fly there now." },
  { kind: "goto", square: 19, text: "A conference in Toronto wants you on stage. Head there now." },
  { kind: "airport", text: "You catch the last airport bus. Move ahead to the next airport." },
  { kind: "back", steps: 3, text: "You left your passport at the hotel. Go back 3 squares." },
  { kind: "prison", text: "Customs takes a close look at your luggage. Straight to Prison, with no Start money." },
  { kind: "each", amount: 25, text: "Everyone chips in for your birthday dinner. Collect $25 from each player." },
  { kind: "each", amount: -25, text: "You lost the bet on the group trip. Pay each player $25." },
  { kind: "pardon", text: "A grateful mayor signs you a Pardon. Keep it until you need to walk out of Prison." },
];

export const PARDON = CARDS.findIndex((c) => c.kind === "pardon");
